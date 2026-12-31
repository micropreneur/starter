import { createLocalEmailAdapter } from '@micropreneur/email'
import { describe, expect, it, vi } from 'vitest'

// Real password hashing takes longer on a busy CI machine.
vi.setConfig({ testTimeout: 30_000 })

const worker = vi.hoisted(() => ({
  env: { BETTER_AUTH_URL: 'http://localhost:3000' } as Record<string, unknown>,
}))

vi.mock('cloudflare:workers', () => ({
  env: worker.env,
  waitUntil: (task: Promise<unknown>) => void task,
}))

import { Route as emailRoute } from '../routes/api/account/email'
import { Route as verificationRoute } from '../routes/api/send-verification'
import { Route as signInRoute } from '../routes/api/sign-in'
import { Route as signUpRoute } from '../routes/api/sign-up'
import { getAuth } from './auth.server'
import { limitDeliveredEmails, limitEmailRequest } from './rate-limits.server'
import {
  accountNumber,
  accountNumberedEmail,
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

const signUp = (account = email, address = HOME) =>
  post(signUpRoute, { email: account, name: 'Owner' }, address)
const requestVerification = (account = email, address = HOME) =>
  post(verificationRoute, { callbackUrl: `${SITE}/sign-in`, email: account }, address)

/** Sends as the app does, past every route. */
const deliver = (template: 'verify_email' | 'welcome', to = email) =>
  limitDeliveredEmails(worker.env as never, createLocalEmailAdapter()).send({
    actionUrl: SITE,
    template,
    to,
  })

describe('emails to one address', () => {
  // Each request comes from another network, so that only the address can be what is counted.
  const network = (index: number) => `198.51.100.${index}`

  it.each([
    ['a password reset', requestReset, true, 202],
    ['a verification link', requestVerification, false, 202],
    ['a sign-up', signUp, undefined, 200],
    ['a sign-up for an unconfirmed account', signUp, false, 200],
  ] as const)('sends one for %s asked for 40 times at once', async (_name, ask, verified, ok) => {
    if (verified !== undefined) await createAccount({ verified })

    const answers = statuses(await allAtOnce(40, (index) => ask(email, network(index))))

    expect(answers.filter((status) => status === ok)).toHaveLength(1)
    expect(answers.filter((status) => status === 429)).toHaveLength(39)
    await eventually(() => expect(sent).toHaveLength(1))
  })

  it.each([
    ['a password reset', requestReset, true],
    ['a verification link', requestVerification, false],
  ] as const)('allows %s once a minute and five times an hour', async (_name, ask, verified) => {
    await createAccount({ verified })
    const nobody = `nobody-${accountNumber}@example.com`
    const askBoth = async (index: number) => {
      const known = await ask(email.toUpperCase(), network(index))
      const unknown = await ask(nobody, network(index))
      expect(unknown.status).toBe(known.status)
      expect(await unknown.clone().text()).toBe(await known.clone().text())
      return known
    }

    expect((await askBoth(0)).status).toBe(202)
    pass(20_000)
    await expectRefusal(await askBoth(1), 40, '40 seconds')
    for (const index of [2, 3, 4, 5]) {
      pass(MINUTE)
      expect((await askBoth(index)).status).toBe(202)
    }
    pass(MINUTE)
    // Five minutes and twenty seconds after the first.
    await expectRefusal(await askBoth(6), 3280, '55 minutes')
    // Asking again at once must not promise a shorter wait.
    await expectRefusal(await askBoth(6), 3280, '55 minutes')
    await eventually(() => expect(sent).toHaveLength(5))
    expect(sent.every((line) => line.includes(email))).toBe(true)

    pass(3280_000)
    expect((await askBoth(7)).status).toBe(202)
  })

  it('gives sign-up the same limit for a new and a known address', async () => {
    await createAccount()
    const nobody = `nobody-${accountNumber}@example.com`
    for (const account of [email, nobody]) {
      expect((await signUp(account)).status).toBe(200)
      await expectRefusal(await signUp(account), 60, '60 seconds')
      // The sign-up already sent a link, so asking for another has to wait as well.
      await expectRefusal(await requestVerification(account), 60, '60 seconds')
    }
  })

  it('lets one sender ask for 100 an hour across all addresses', async () => {
    const answers = await inTurn(101, (index) => requestReset(`person-${index}@example.com`))
    expect(statuses(answers.slice(0, 100))).toEqual(Array(100).fill(202))
    await expectRefusal(answers[100] as Response, 3600, '60 minutes')
    expect((await requestReset('person-101@example.com', '203.0.113.2')).status).toBe(202)
  })

  it('stops any other code from sending more than six a minute and 24 an hour', async () => {
    await inTurn(6, () => deliver('welcome'))
    await deliver('welcome', ` ${email.toUpperCase()} `)
    expect(sent).toHaveLength(6)
    expect(console.warn).toHaveBeenCalledOnce()
    for (let index = 0; index < 4; index += 1) {
      pass(MINUTE)
      await inTurn(6, () => deliver('welcome'))
    }
    expect(sent).toHaveLength(24)
    await deliver('verify_email')
    expect(sent).toHaveLength(25)
  })

  it('sends an email that could not be counted', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const env = { BETTER_AUTH_SECRET: SECRET, DB: { prepare: () => ({}) } }
    const email = limitDeliveredEmails(env as never, createLocalEmailAdapter())
    await email.send({ template: 'welcome', to: 'a@example.com' })
    expect(sent).toHaveLength(1)
    expect(report).toHaveBeenCalledOnce()
  })

  it('does not count refused repeats for one address towards the limit of the network', async () => {
    expect((await requestReset()).status).toBe(202)
    const repeats = await inTurn(100, () => requestReset())
    expect(statuses(repeats)).toEqual(Array(100).fill(429))
    expect((await requestReset(`other-${email}`)).status).toBe(202)
  })

  it('does not start another minute with a try that the hour refuses', async () => {
    for (let index = 0; index < 5; index += 1) {
      expect((await requestReset()).status).toBe(202)
      pass(MINUTE)
    }
    pass(54 * MINUTE + 50_000)
    await expectRefusal(await requestReset(), 10, '10 seconds')
    pass(10_000)
    expect((await requestReset()).status).toBe(202)
  })

  it('counts each kind of request on its own', async () => {
    await createAccount({ verified: false })
    expect((await requestVerification()).status).toBe(202)
    expect((await requestReset()).status).toBe(202)
    await eventually(() => expect(sent).toHaveLength(2))
  })

  /** For an unconfirmed address, "send the link again" and "forgot password" send the same email. */
  it.each([
    [
      'at the end of one hour and the start of the next',
      [0, 60, 61, 62, 63, 64, 120, 121, 122, 123, 124],
      [4, 60, 61, 62, 63, 64, 65, 66, 67, 68, 124],
    ],
    ['in every minute', [0, 1, 2, 3, 4], [0.1, 1.1, 2.1, 3.1, 4.1]],
    ['one form after the other', [0, 1, 2, 3, 4], [5, 6, 7, 8, 9]],
  ])('never drops an email it promised, asked for %s', async (_name, verify, reset) => {
    const begin = Date.now()
    const due: number[] = []
    for (const [kind, minutes] of [['verify', verify] as const, ['reset', reset] as const]) {
      for (const [index, minute] of minutes.entries()) {
        const at = begin + minute * MINUTE
        vi.setSystemTime(at)
        const request = new Request(SITE, { headers: { 'CF-Connecting-IP': network(index) } })
        expect(await limitEmailRequest(worker.env as never, request, kind, email)).toBeUndefined()
        // Every other email leaves later than the next one does.
        due.push(at + (index % 2 ? 0 : 20_000))
      }
    }
    for (const at of due.sort((one, other) => one - other)) {
      vi.setSystemTime(at)
      await deliver('verify_email')
    }
    // A new Google account for the address gets the same email.
    await deliver('verify_email')
    expect(sent).toHaveLength(verify.length + reset.length + 1)
  })

  it('does not show that an email from the sign-in service was held back', async () => {
    await createAccount()
    const input = { email, redirectTo: `${SITE}/reset-password` }
    const answers = await inTurn(8, () => getAuth().requestPasswordReset(input, new Headers()))
    expect(statuses(answers)).toEqual(Array(8).fill(200))
    await eventually(() => expect(console.warn).toHaveBeenCalledTimes(2))
    expect(sent).toHaveLength(6)
  })

  it('still reports an email that failed for another reason', async () => {
    const email = limitDeliveredEmails(worker.env as never, {
      provider: 'local',
      send: () => Promise.reject(new Error('made-up fault')),
    })
    await expect(email.send({ template: 'welcome', to: 'a@example.com' })).rejects.toThrow(
      'made-up fault',
    )
  })

  it('stores no address, and nothing that can be worked out without the secret', async () => {
    const keys = async (secret: string) => {
      await database.prepare('DELETE FROM rate_limits').run()
      const env = { BETTER_AUTH_SECRET: secret, DB: database }
      await limitEmailRequest(env, new Request(SITE), 'reset', email)
      const { results } = await database
        .prepare('SELECT key FROM rate_limits ORDER BY key')
        .all<{ key: string }>()
      return results.map(({ key }) => key.split(':').at(-1))
    }
    const stored = await keys(SECRET)
    expect(stored).toHaveLength(3)
    expect(stored.every((key) => /^[\da-f]{64}$/.test(key ?? ''))).toBe(true)
    expect(await keys(SECRET)).toEqual(stored)
    expect((await keys('another-secret')).some((key) => stored.includes(key))).toBe(false)
  })
})

describe('a change of address', () => {
  const signedIn = async () => {
    await createAccount()
    return cookieFrom(await signIn(PASSWORD))
  }
  const change = (newEmail: string, cookie: string, address = HOME) =>
    post(emailRoute, { callbackUrl: `${SITE}/app/settings/profile`, newEmail }, address, cookie)

  it('emails one address once a minute, whoever asks, and answers alike for any address', async () => {
    const taken = email
    const first = await signedIn()
    accountNumberedEmail('second')
    const second = await signedIn()
    const free = `free-${email}`
    for (const target of [taken, free]) {
      const answer = await change(target, second, '203.0.113.8')
      expect(answer.status).toBe(200)
      expect(await answer.json()).toEqual({ status: true })
      if (target === free) {
        await expectRefusal(await change(free.toUpperCase(), first), 60, '60 seconds')
      }
    }
    await eventually(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toContain(free)
  })

  it('lets one person ask five times an hour, from any network', async () => {
    const cookie = await signedIn()
    const answers = await inTurn(6, (index) =>
      change(`target-${index}-${email}`, cookie, `198.51.100.${index}`),
    )
    expect(statuses(answers.slice(0, 5))).toEqual(Array(5).fill(200))
    await expectRefusal(answers[5] as Response, 3600, '60 minutes')
    await eventually(() => expect(sent).toHaveLength(5))
  })

  it('does not count a refused repeat towards the five an hour', async () => {
    const cookie = await signedIn()
    const target = (index: number) => `target-${index}-${email}`
    expect((await change(target(0), cookie)).status).toBe(200)
    expect(statuses(await inTurn(6, () => change(target(0), cookie)))).toEqual(Array(6).fill(429))
    const others = await inTurn(5, (index) => change(target(index + 1), cookie))
    expect(statuses(others)).toEqual([200, 200, 200, 200, 429])
  })

  it('does not use up the password resets of the address', async () => {
    const owner = email
    await createAccount()
    accountNumberedEmail('asker')
    expect((await change(owner, await signedIn())).status).toBe(200)
    expect((await requestReset(owner)).status).toBe(202)
    await eventually(() => expect(sent).toHaveLength(1))
  })
})

describe('a group of 50 behind one network', () => {
  it('can all sign up within the hour, and all ask for one more email', async () => {
    const ask = (kind: 'reset' | 'verify', index: number) => {
      const request = new Request(SITE, { headers: { 'CF-Connecting-IP': HOME } })
      return limitEmailRequest(worker.env as never, request, kind, `group-${index}-${email}`)
    }
    expect(await allAtOnce(50, (index) => ask('verify', index))).toEqual(Array(50).fill(undefined))
    expect(await allAtOnce(50, (index) => ask('reset', index))).toEqual(Array(50).fill(undefined))
    expect((await ask('reset', 50))?.status).toBe(429)
  })

  it('is not stopped by one person who enters wrong passwords', async () => {
    await inTurn(5, () => signIn(WRONG))
    expect((await signIn(WRONG)).status).toBe(429)
    expect((await signIn(WRONG, HOME, `other-${email}`)).status).toBe(401)
  })
})

describe('the Worker', () => {
  it('still limits each sender without the binding, and says that it is missing', async () => {
    const { AUTH_RATE_LIMITER } = worker.env
    delete worker.env.AUTH_RATE_LIMITER
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ask = (address = HOME) => post(signInRoute, {}, address)

    const answers = statuses(await allAtOnce(12, () => ask()))
    expect(answers.filter((status) => status === 429)).toEqual([429, 429])
    expect((await ask('203.0.113.2')).status).toBe(400)
    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('AUTH_RATE_LIMITER is missing'),
    )
    worker.env.AUTH_RATE_LIMITER = AUTH_RATE_LIMITER
  })

  const keys = async () => {
    const { results } = await database
      .prepare('SELECT key FROM rate_limits ORDER BY key')
      .all<{ key: string }>()
    return results.map(({ key }) => key.split(':', 1)[0])
  }

  it('removes old counts whenever a new one starts, and keeps the others', async () => {
    await requestReset()
    expect(await keys()).toEqual(['email-hour', 'email-minute', 'email-sender'])
    pass(2 * MINUTE)
    await signIn(WRONG)
    await eventually(async () =>
      expect(await keys()).toEqual(['email-hour', 'email-sender', 'password-all', 'password']),
    )
  })

  it('removes a bounded number of old counts at once', async () => {
    await database
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 250)
        INSERT INTO rate_limits (key, count, resets_at) SELECT 'old:' || i, 1, i FROM n`,
      )
      .run()
    const left = async () => (await keys()).filter((key) => key === 'old').length
    await limitEmailRequest(worker.env as never, new Request(SITE), 'reset', email)
    await eventually(async () => expect(await left()).toBe(0))
  })

  it('answers although old counts cannot be removed', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    await database
      .prepare(`CREATE TRIGGER fault BEFORE DELETE ON rate_limits BEGIN
        SELECT RAISE(FAIL, 'made-up fault'); END`)
      .run()
    try {
      await database.prepare("INSERT INTO rate_limits VALUES ('old:1', 1, 1)").run()
      expect((await requestReset()).status).toBe(202)
      await eventually(() => expect(report).toHaveBeenCalled())
    } finally {
      await database.prepare('DROP TRIGGER fault').run()
    }
  })

  it('counts nothing without the secret once deployed', async () => {
    vi.stubEnv('DEV', false)
    try {
      const count = limitEmailRequest({ DB: database }, new Request(SITE), 'reset', email)
      await expect(count).rejects.toThrow('BETTER_AUTH_SECRET is required')
      expect(await keys()).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
