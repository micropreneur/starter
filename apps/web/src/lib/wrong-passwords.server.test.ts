import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Real password hashing takes longer on a busy CI machine.
vi.setConfig({ testTimeout: 30_000 })

const worker = vi.hoisted(() => ({
  env: { BETTER_AUTH_URL: 'http://localhost:3000' } as Record<string, unknown>,
}))

vi.mock('cloudflare:workers', () => ({
  env: worker.env,
  waitUntil: (task: Promise<unknown>) => void task,
}))

import { Route as deleteRoute } from '../routes/api/account/delete'
import { Route as passwordRoute } from '../routes/api/account/password'
import { Route as resetRoute } from '../routes/api/reset-password'
import { liftPasswordLimits, limitSignIn } from './rate-limits.server'
import {
  allAtOnce,
  cookieFrom,
  createAccount,
  database,
  email,
  eventually,
  expectRefusal,
  HOME,
  inTurn,
  MINUTE,
  PASSWORD,
  pass,
  post,
  requestReset,
  SECRET,
  SITE,
  sent,
  signIn,
  startLimitsDatabase,
  statuses,
  WRONG,
} from './rate-limits.testing'

startLimitsDatabase(worker.env)

describe('wrong passwords', () => {
  it('stops a sender after five, also when they arrive at once', async () => {
    await createAccount()
    const answers = statuses(await allAtOnce(20, () => signIn(WRONG)))
    expect(answers.filter((status) => status === 401)).toHaveLength(5)
    expect(answers.filter((status) => status === 429)).toHaveLength(15)

    // Not even the right password is checked now, or the answer would give it away.
    await expectRefusal(await signIn(PASSWORD), 900, '15 minutes')
    // The owner, on another network, does not notice.
    expect((await signIn(PASSWORD, '203.0.113.2')).status).toBe(200)

    pass(15 * MINUTE)
    expect((await signIn(PASSWORD)).status).toBe(200)
  })

  it('answers alike for an address without an account', async () => {
    await createAccount()
    const known = await inTurn(6, () => signIn(WRONG))
    const unknown = await inTurn(6, () => signIn(WRONG, HOME, `nobody-${email}`))
    expect(statuses(known)).toEqual([401, 401, 401, 401, 401, 429])
    expect(statuses(unknown)).toEqual(statuses(known))
    expect(await unknown[5]?.text()).toBe(await known[5]?.text())
  })

  it('does not count the right password, and starts again after it', async () => {
    await createAccount()
    expect(statuses(await inTurn(8, () => signIn(PASSWORD)))).toEqual(Array(8).fill(200))
    for (let round = 0; round < 2; round += 1) {
      expect(statuses(await inTurn(4, () => signIn(WRONG)))).toEqual([401, 401, 401, 401])
      expect((await signIn(PASSWORD)).status).toBe(200)
    }
  })

  it('does not count the right password of an address that is not confirmed yet', async () => {
    await createAccount({ verified: false })
    expect(statuses(await inTurn(8, () => signIn(PASSWORD)))).toEqual(Array(8).fill(403))
  })

  it('does not lower a newer count when a slow sign-in ends', async () => {
    await createAccount()
    const request = new Request(SITE, { headers: { 'CF-Connecting-IP': HOME } })
    await limitSignIn({ DB: database, BETTER_AUTH_SECRET: SECRET }, request, email, async () => {
      pass(15 * MINUTE)
      await inTurn(5, () => signIn(WRONG))
      return new Response(null, { status: 403 })
    })
    expect((await signIn(WRONG)).status).toBe(429)
  })

  /** Twenty wrong tries from four networks, five each. */
  async function guessFromManyNetworks() {
    const answers = await inTurn(20, (index) => signIn(WRONG, `198.51.100.${index % 4}`))
    expect(statuses(answers)).toEqual(Array(20).fill(401))
  }

  it('stops guessing from many networks, but not the owner on a known one', async () => {
    await createAccount()
    expect((await signIn(PASSWORD, HOME)).status).toBe(200)
    await guessFromManyNetworks()

    await expectRefusal(await signIn(WRONG, '198.51.100.9'), 600, '10 minutes')
    expect((await signIn(PASSWORD, HOME)).status).toBe(200)
    // A wrong password from the known network still counts for that network.
    expect(statuses(await inTurn(6, () => signIn(WRONG, HOME)))).toEqual([
      401, 401, 401, 401, 401, 429,
    ])
  })

  it('keeps an owner on a new network waiting for ten minutes at most', async () => {
    await createAccount()
    await guessFromManyNetworks()
    // Waiting tries do not use up the owner's own five.
    for (const response of await inTurn(6, () => signIn(PASSWORD))) {
      await expectRefusal(response, 600, '10 minutes')
    }
    pass(10 * MINUTE)
    expect((await signIn(PASSWORD)).status).toBe(200)
  })

  it('lets the owner in at once after an emailed password reset', async () => {
    await createAccount()
    // Uses up both the owner's own tries and those of the whole account.
    await inTurn(5, () => signIn(WRONG))
    await inTurn(15, (index) => signIn(WRONG, `198.51.100.${index % 3}`))
    expect((await signIn(PASSWORD)).status).toBe(429)
    expect((await signIn(PASSWORD, '203.0.113.3')).status).toBe(429)
    expect((await requestReset()).status).toBe(202)
    await eventually(() => expect(sent).toHaveLength(1))
    const token = sent[0]?.match(/reset-password\/([^?]+)/)?.[1]
    const newPassword = 'made-up-new-password'
    expect((await post(resetRoute, { newPassword, token })).status).toBe(200)

    expect((await signIn(newPassword)).status).toBe(200)
    expect((await signIn(newPassword, '203.0.113.3')).status).toBe(200)
  })

  it('lifts the limits of nobody else after a password reset', async () => {
    const other = `other-${email}`
    await inTurn(5, () => signIn(WRONG, HOME, other))
    await liftPasswordLimits(worker.env as never, email)
    expect((await signIn(WRONG, HOME, other)).status).toBe(429)
  })

  it('forgets a known network after 30 days without a sign-in', async () => {
    await createAccount()
    expect((await signIn(PASSWORD)).status).toBe(200)
    pass(30 * 24 * 60 * MINUTE - 1)
    await guessFromManyNetworks()
    expect((await signIn(WRONG)).status).toBe(401)
    pass(1)
    expect((await signIn(PASSWORD)).status).toBe(429)
  })

  it('counts an address alike in any letter case', async () => {
    await createAccount()
    await inTurn(5, () => signIn(WRONG, HOME, email.toUpperCase()))
    expect((await signIn(PASSWORD)).status).toBe(429)
  })

  it('does not count the right current password', async () => {
    await createAccount()
    let cookie = cookieFrom(await signIn(PASSWORD))
    const change = async () => {
      const input = { currentPassword: PASSWORD, newPassword: PASSWORD }
      const response = await post(passwordRoute, input, HOME, cookie)
      cookie = cookieFrom(response)
      return response
    }
    expect(statuses(await inTurn(6, change))).toEqual(Array(6).fill(200))
  })

  describe('when a count cannot be stored after the answer is known', () => {
    /** Makes the database refuse some writes to the counts, as a fault in it would. */
    const refuse = (write: 'DELETE' | 'UPDATE') =>
      database
        .prepare(`CREATE TRIGGER fault BEFORE ${write} ON rate_limits BEGIN
          SELECT RAISE(FAIL, 'made-up fault'); END`)
        .run()
    beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
    afterEach(() => database.prepare('DROP TRIGGER fault').run())

    it.each(['DELETE', 'UPDATE'] as const)('still signs the owner in (%s)', async (write) => {
      await createAccount()
      await refuse(write)
      const response = await signIn(PASSWORD)
      expect(response.status).toBe(200)
      expect(cookieFrom(response)).toContain('session')
      expect(console.error).toHaveBeenCalledOnce()
    })

    it('still answers a changed password and a refused deletion', async () => {
      await createAccount()
      const cookie = cookieFrom(await signIn(PASSWORD))
      await refuse('UPDATE')
      const remove = { callbackUrl: `${SITE}/`, password: WRONG }
      // The first count of a period is an insert, so only giving it back fails.
      expect((await post(deleteRoute, remove, HOME, cookie)).status).toBe(400)
      await database.prepare('DROP TRIGGER fault').run()
      await database.prepare('DELETE FROM rate_limits').run()
      await refuse('UPDATE')
      const change = { currentPassword: PASSWORD, newPassword: 'made-up-new-password' }
      expect((await post(passwordRoute, change, HOME, cookie)).status).toBe(200)
      expect(console.error).toHaveBeenCalledTimes(2)
    })

    it('still finishes a password reset and confirms the address', async () => {
      await createAccount({ verified: false })
      expect((await requestReset()).status).toBe(202)
      await eventually(() => expect(sent).toHaveLength(1))
      const token = sent[0]?.match(/reset-password\/([^?]+)/)?.[1]
      await refuse('DELETE')
      await signIn(WRONG)
      const newPassword = 'made-up-new-password'
      expect((await post(resetRoute, { newPassword, token })).status).toBe(200)
      expect(console.error).toHaveBeenCalledOnce()
      expect((await signIn(newPassword)).status).toBe(200)
    })
  })

  it('stops a signed-in visitor who does not know the current password', async () => {
    await createAccount()
    const cookie = cookieFrom(await signIn(PASSWORD))
    const change = (currentPassword: string) =>
      post(passwordRoute, { currentPassword, newPassword: 'made-up-new-password' }, HOME, cookie)
    const remove = () =>
      post(deleteRoute, { callbackUrl: `${SITE}/`, password: WRONG }, HOME, cookie)

    // Both forms count together.
    expect(statuses(await inTurn(3, () => change(WRONG)))).toEqual([400, 400, 400])
    expect(statuses(await inTurn(2, remove))).toEqual([400, 400])
    await expectRefusal(await change(PASSWORD), 900, '15 minutes')
    await expectRefusal(await remove(), 900, '15 minutes')
    pass(15 * MINUTE)
    expect((await change(PASSWORD)).status).toBe(200)
  })

  it('sends one account deletion email a minute', async () => {
    await createAccount()
    const cookie = cookieFrom(await signIn(PASSWORD))
    const remove = (password: string) =>
      post(deleteRoute, { callbackUrl: `${SITE}/`, password }, HOME, cookie)

    // A mistyped password sends nothing, so the owner may correct it at once.
    expect((await remove(WRONG)).status).toBe(400)
    expect((await remove(PASSWORD)).status).toBe(200)
    await expectRefusal(await remove(PASSWORD), 60, '60 seconds')
    await eventually(() => expect(sent).toHaveLength(1))
  })
})
