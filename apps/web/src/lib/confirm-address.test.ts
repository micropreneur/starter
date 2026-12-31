import { readdirSync, readFileSync } from 'node:fs'
import type { EmailMessage } from '@micropreneur/email'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Each test hashes several real passwords, which takes seconds on a busy CI machine.
vi.setConfig({ testTimeout: 30_000 })

const SITE = 'http://localhost:3000'
const OWNER_PASSWORD = 'made-up-owner-password'
const OTHER_PASSWORD = 'made-up-other-password'
const worker = vi.hoisted(() => ({
  emails: [] as EmailMessage[],
  env: {
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
    BETTER_AUTH_URL: 'http://localhost:3000',
    GOOGLE_CLIENT_ID: 'made-up-client',
    GOOGLE_CLIENT_SECRET: 'made-up-secret',
  } as Record<string, unknown>,
  tasks: [] as Promise<unknown>[],
}))

vi.mock('cloudflare:workers', () => ({
  env: worker.env,
  waitUntil: (task: Promise<unknown>) => worker.tasks.push(task),
}))
vi.mock('@micropreneur/email', async (importOriginal) => {
  const email = await importOriginal<typeof import('@micropreneur/email')>()
  return {
    ...email,
    createLocalEmailAdapter: () =>
      email.createLocalEmailAdapter(({ message }) => worker.emails.push(message)),
  }
})

import { Route as passwordResetRoute } from '../routes/api/request-password-reset'
import { Route as resetPasswordRoute } from '../routes/api/reset-password'
import { Route as sendVerificationRoute } from '../routes/api/send-verification'
import { Route as socialRoute } from '../routes/api/sign-in-social'
import { Route as signUpRoute } from '../routes/api/sign-up'
import { getAuth } from './auth.server'
import { addressLinkNotice, signInNotice } from './sign-in-notice'

const migrationsDirectory = new URL('../../../../packages/db/migrations/', import.meta.url)

let miniflare: Miniflare
let database: D1Database
let email: string
let accountNumber = 0
/** Runs a task once, right after the app's next statement that starts with `sql`. */
let interruption: { sql: string; task: () => Promise<unknown> } | undefined

beforeAll(async () => {
  miniflare = new Miniflare({
    d1Databases: ['DB'],
    modules: true,
    script: 'export default { fetch: () => new Response(null, { status: 404 }) }',
  })
  database = (await miniflare.getD1Database('DB')) as unknown as D1Database
  // The app's own view of the database, so a test can act between two of its statements.
  worker.env.DB = {
    batch: (statements: D1PreparedStatement[]) => database.batch(statements),
    prepare: (sql: string) => {
      const statement = database.prepare(sql)
      if (!interruption || !sql.startsWith(interruption.sql)) return statement
      const { task } = interruption
      interruption = undefined
      return pauseAfter(statement, task)
    },
  }

  for (const filename of readdirSync(migrationsDirectory)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    const migration = readFileSync(new URL(filename, migrationsDirectory), 'utf8')
    for (const statement of migration.split('--> statement-breakpoint')) {
      const sql = statement.trim()
      if (sql) await database.prepare(sql).run()
    }
  }
}, 30_000)

afterAll(async () => {
  await miniflare.dispose()
})

beforeEach(() => {
  accountNumber += 1
  email = `address-${accountNumber}@example.com`
  worker.emails.length = 0
})

/** Waits for work the Worker finishes after it has answered, including work that work starts. */
async function settle() {
  while (worker.tasks.length > 0) await Promise.allSettled(worker.tasks.splice(0))
}

/** The provider's own endpoint, which the app closes to the outside. The same rules hold for it. */
const provider = {
  options: {
    server: {
      handlers: {
        POST: ({ request }: { request: Request }) => getAuth().handleRequest(request),
      },
    },
  },
}

async function post(route: unknown, path: string, body: unknown): Promise<Response> {
  // These tests repeat requests at once, which the limits on tries would refuse.
  await database.prepare('DELETE FROM rate_limits').run()
  const { options } = route as {
    options: {
      server: { handlers: { POST: (input: { request: Request }) => Promise<Response> } }
    }
  }
  const response = await options.server.handlers.POST({
    request: new Request(`${SITE}${path}`, {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', origin: SITE },
      method: 'POST',
    }),
  })
  await settle()
  return response
}

const signUpRoutes = {
  '/api/auth/sign-up/email': (password: string) =>
    post(provider, '/api/auth/sign-up/email', { email, name: 'Person', password }),
  '/api/sign-up': (password: string) =>
    post(signUpRoute, '/api/sign-up', {
      callbackUrl: '/app/registry?q=desk',
      email,
      name: 'Person',
      password,
      workspace: { name: 'Person Labs' },
    }),
}

/** Opens an emailed link and, if it leads to the password page, chooses the owner's password. */
async function openLink(message: EmailMessage | undefined) {
  if (!message?.actionUrl) throw new Error('Expected an email with a link.')
  const response = await getAuth().handleRequest(new Request(message.actionUrl))
  const page = new URL(response.headers.get('location') ?? '', SITE)
  const token = page.searchParams.get('token')
  if (token) {
    const body = { newPassword: OWNER_PASSWORD, token }
    expect((await post(resetPasswordRoute, '/api/reset-password', body)).status).toBe(200)
  }
  return page
}

async function signInStatus(password: string) {
  return (await getAuth().signIn({ email, password }, new Headers())).status
}

function cookiesFrom(response: Response) {
  const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0])
  return new Headers({ cookie: cookies.join('; ') })
}

/** The whole Google sign-in, with Google's token answer made up here. */
async function googleCallback(person: string, emailVerified: boolean, address = email) {
  const start = await post(socialRoute, '/api/sign-in-social', {
    callbackUrl: `${SITE}/app/registry?q=desk`,
    provider: 'google',
  })
  const { url } = (await start.json()) as { url: string }
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const claims = {
    email: address,
    email_verified: emailVerified,
    name: 'Person',
    sub: `${person}-${email}`,
  }
  const google = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    expect(String(input)).toBe('https://oauth2.googleapis.com/token')
    return Response.json({
      access_token: 'made-up-token',
      id_token: `${encode({ alg: 'none' })}.${encode(claims)}.made-up`,
      token_type: 'Bearer',
    })
  })
  try {
    const callback = new URL('/api/auth/callback/google', SITE)
    callback.searchParams.set('code', 'made-up-code')
    callback.searchParams.set('state', new URL(url).searchParams.get('state') ?? '')
    const request = new Request(callback, { headers: cookiesFrom(start) })
    const response = await getAuth().handleRequest(request)
    await settle()
    return response
  } finally {
    google.mockRestore()
  }
}

async function signInWithGoogle(person: string, emailVerified: boolean, address = email) {
  return cookiesFrom(await googleCallback(person, emailVerified, address))
}

/** Runs `task` after the statement has finished and before its result is returned. */
function pauseAfter(statement: D1PreparedStatement, task: () => Promise<unknown>) {
  return new Proxy(statement, {
    get(target, key: 'all' | 'bind' | 'raw' | 'run') {
      if (key === 'bind') {
        return (...values: unknown[]) => pauseAfter(target.bind(...values), task)
      }
      return async () => {
        const result = await target[key]()
        await task()
        return result
      }
    },
  })
}

async function sessionCount() {
  const row = await database
    .prepare(
      `SELECT count(*) AS total FROM sessions
      WHERE user_id = (SELECT id FROM users WHERE email = ?)`,
    )
    .bind(email)
    .first<{ total: number }>()
  return row?.total
}

const templates = () => worker.emails.map(({ template }) => template)

describe('confirming an email address', () => {
  const orders = [
    ['first', [OTHER_PASSWORD, OWNER_PASSWORD]],
    ['last', [OWNER_PASSWORD, OTHER_PASSWORD]],
    ['first and last', [OTHER_PASSWORD, OWNER_PASSWORD, OTHER_PASSWORD]],
  ] as const
  const cases = orders.flatMap(([order, passwords]) =>
    (['/api/sign-up', '/api/auth/sign-up/email'] as const).flatMap((route) =>
      (['oldest', 'newest'] as const).map((link) => ({ link, order, passwords, route })),
    ),
  )

  it.each(cases)(
    'keeps only the password its owner chose when someone else signs up $order on $route ($link link)',
    async ({ link, passwords, route }) => {
      for (const password of passwords) {
        expect((await signUpRoutes[route](password)).status).toBe(200)
      }

      await openLink(worker.emails.at(link === 'oldest' ? 0 : -1))

      expect(await signInStatus(OTHER_PASSWORD)).toBe(401)
      expect(await signInStatus(OWNER_PASSWORD)).toBe(200)
    },
  )

  it('emails every sign-up for an unconfirmed address and none for a confirmed one', async () => {
    await signUpRoutes['/api/sign-up'](OTHER_PASSWORD)
    await signUpRoutes['/api/auth/sign-up/email'](OTHER_PASSWORD)
    await signUpRoutes['/api/sign-up'](OWNER_PASSWORD)
    expect(templates()).toEqual(['verify_email', 'verify_email', 'verify_email'])

    await openLink(worker.emails.at(-1))
    expect(templates().at(-1)).toBe('welcome')

    await signUpRoutes['/api/sign-up'](OTHER_PASSWORD)
    await signUpRoutes['/api/auth/sign-up/email'](OTHER_PASSWORD)
    expect(worker.emails).toHaveLength(4)
    expect(await signInStatus(OWNER_PASSWORD)).toBe(200)
  })

  it('answers the same when the email cannot be sent', async () => {
    const failing = vi.spyOn(worker.emails, 'push').mockImplementation(() => {
      throw new Error('made-up email outage')
    })
    try {
      for (const _attempt of ['new address', 'known address']) {
        const response = await signUpRoutes['/api/sign-up'](OWNER_PASSWORD)
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ status: true })
      }
      expect(failing).toHaveBeenCalledTimes(2)
    } finally {
      failing.mockRestore()
    }
  })

  it('answers before it prepares the email', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    interruption = { sql: 'insert into "verifications"', task: () => held }
    const headers = new Headers()
    // This would never finish if the answer waited for the email.
    expect((await getAuth().signUp({ email, name: 'Person' }, headers)).status).toBe(200)
    expect(worker.emails).toHaveLength(0)
    release()
    await settle()
    expect(templates()).toEqual(['verify_email'])
  })

  it('reports an email that could not be prepared', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    interruption = {
      sql: 'insert into "verifications"',
      task: () => Promise.reject(new Error('made-up outage')),
    }
    try {
      expect((await signUpRoutes['/api/sign-up'](OWNER_PASSWORD)).status).toBe(200)
      expect(report).toHaveBeenCalledWith(
        'The confirmation email could not be sent.',
        expect.any(Error),
      )
    } finally {
      report.mockRestore()
    }
  })

  it('returns to the page the person came for', async () => {
    await signUpRoutes['/api/sign-up'](OWNER_PASSWORD)
    const page = await openLink(worker.emails.at(-1))
    expect(page.origin + page.pathname).toBe(`${SITE}/reset-password`)
    expect(page.searchParams.get('callbackUrl')).toBe(
      '/sign-in?callbackUrl=%2Fapp%2Fregistry%3Fq%3Ddesk',
    )
  })

  it('does not confirm the address when the link is only opened', async () => {
    await signUpRoutes['/api/auth/sign-up/email'](OTHER_PASSWORD)
    const link = worker.emails.at(-1)?.actionUrl ?? ''
    await getAuth().handleRequest(new Request(link))
    expect(await signInStatus(OTHER_PASSWORD)).toBe(403)
  })

  it.each([
    [
      'a password reset',
      () =>
        post(passwordResetRoute, '/api/request-password-reset', {
          email,
          redirectTo: `${SITE}/reset-password`,
        }),
    ],
    [
      'a new confirmation email',
      () =>
        post(sendVerificationRoute, '/api/send-verification', {
          callbackUrl: `${SITE}/sign-in`,
          email,
        }),
    ],
  ])('also works through %s', async (_name, request) => {
    await signUpRoutes['/api/auth/sign-up/email'](OTHER_PASSWORD)
    expect((await request()).status).toBe(202)
    expect(worker.emails).toHaveLength(2)

    await openLink(worker.emails.at(-1))

    expect(await signInStatus(OTHER_PASSWORD)).toBe(401)
    expect(await signInStatus(OWNER_PASSWORD)).toBe(200)
  })

  it('gives an unconfirmed Google account no session, only an email', async () => {
    expect(await getAuth().getSession(await signInWithGoogle('other', false))).toBeNull()
    expect(templates()).toEqual(['verify_email'])

    await openLink(worker.emails.at(-1))

    expect(await getAuth().getSession(await signInWithGoogle('other', false))).toBeNull()
    expect(await signInStatus(OWNER_PASSWORD)).toBe(200)
  })

  it('gives no session when the owner confirms during a Google sign-in', async () => {
    await signInWithGoogle('other', false)
    const confirm = vi.fn(() => openLink(worker.emails[0]))
    interruption = { sql: 'update "accounts"', task: confirm }

    const session = await signInWithGoogle('other', false)

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(await getAuth().getSession(session)).toBeNull()
    expect(await sessionCount()).toBe(0)
    expect(await signInStatus(OWNER_PASSWORD)).toBe(200)
  })

  it('does not accept a session an unconfirmed account already had, and ends it', async () => {
    const early = await signInWithGoogle('other', true)
    expect(await getAuth().getSession(early)).not.toBeNull()
    await database.prepare('UPDATE users SET email_verified = 0 WHERE email = ?').bind(email).run()
    expect(await getAuth().getSession(early)).toBeNull()

    await signUpRoutes['/api/sign-up'](OWNER_PASSWORD)
    await openLink(worker.emails.at(-1))

    expect(await getAuth().getSession(early)).toBeNull()
    expect(await sessionCount()).toBe(0)
  })

  it('lets the owner use Google and the password after confirming', async () => {
    await signUpRoutes['/api/auth/sign-up/email'](OTHER_PASSWORD)
    expect(await getAuth().getSession(await signInWithGoogle('owner', true))).toBeNull()

    await openLink(worker.emails.at(-1))

    const session = await signInWithGoogle('owner', true)
    expect((await getAuth().getSession(session))?.user.email).toBe(email)
    expect(await signInStatus(OWNER_PASSWORD)).toBe(200)
    expect(await signInStatus(OTHER_PASSWORD)).toBe(401)
  })

  it('keeps a linked Google account when a confirmed person resets the password', async () => {
    const google = await signInWithGoogle('owner', true)
    expect(await getAuth().getSession(google)).not.toBeNull()
    await signUpRoutes['/api/auth/sign-up/email'](OTHER_PASSWORD)
    expect(await signInStatus(OTHER_PASSWORD)).toBe(401)

    await getAuth().requestPasswordReset(
      { email, redirectTo: `${SITE}/reset-password` },
      new Headers(),
    )
    await settle()
    expect(templates()).toEqual(['reset_password'])
    await openLink(worker.emails.at(-1))

    expect(templates()).toEqual(['reset_password'])
    expect(await getAuth().getSession(google)).toBeNull()
    expect(await getAuth().getSession(await signInWithGoogle('owner', true))).not.toBeNull()
    expect(await signInStatus(OWNER_PASSWORD)).toBe(200)
  })
})

describe('a Google sign-in that needs a confirmed address', () => {
  it('returns to the sign-in page and does not tell whether an account exists', async () => {
    const attempt = async (address: string) => {
      const response = await googleCallback(address, false, address)
      return { headers: [...response.headers], status: response.status }
    }
    const unknown = await attempt(email)
    const location = new Headers(unknown.headers).get('location') ?? ''
    expect(location).toBe(
      `${SITE}/sign-in?callbackUrl=%2Fapp%2Fregistry%3Fq%3Ddesk&error=address_not_confirmed`,
    )
    expect(signInNotice('address_not_confirmed')).toContain('Forgot password?')
    expect(templates()).toEqual(['verify_email'])

    const unconfirmed = `unconfirmed-${email}`
    await getAuth().signUp({ email: unconfirmed, name: 'Person' }, new Headers())
    expect(await attempt(unconfirmed)).toEqual(unknown)

    await settle()
    await openLink(worker.emails.findLast(({ to }) => to === unconfirmed))
    expect(await attempt(unconfirmed)).toEqual(unknown)
  })

  it('explains any other failure without repeating the code', () => {
    expect(signInNotice(undefined)).toBeUndefined()
    for (const code of ['made-up <b>', 'constructor', '']) {
      expect(signInNotice(code)).toBe('Sign-in could not be completed. Please try again.')
    }
  })
})

describe('changing the address of an account', () => {
  const newAddress = () => `new-${email}`
  /** A change link must be newer than the password, and links carry whole seconds. */
  const nextSecond = () =>
    new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000) + 5))
  const signInTo = async (address: string, password: string) =>
    getAuth().signIn({ email: address, password }, new Headers())

  async function askToChange(session: Headers, address: string) {
    const headers = new Headers(session)
    headers.set('origin', SITE)
    const input = { callbackUrl: `${SITE}/app/settings/profile`, newEmail: address }
    expect((await getAuth().changeEmail(input, headers)).status).toBe(200)
    await settle()
    const message = worker.emails.at(-1)
    expect(message).toMatchObject({ template: 'change_email', to: address })
    expect(message?.name).toBeUndefined()
    return message?.actionUrl ?? ''
  }
  const open = (link: string, headers = new Headers()) =>
    getAuth().handleRequest(new Request(link, { headers }))
  async function reset(address: string) {
    await getAuth().requestPasswordReset(
      { email: address, redirectTo: `${SITE}/reset-password` },
      new Headers(),
    )
    await settle()
    return worker.emails.at(-1)
  }
  async function accountWithBoth() {
    await signUpRoutes['/api/sign-up'](OTHER_PASSWORD)
    await openLink(worker.emails.at(-1))
    return signInWithGoogle('asker', true)
  }

  it('keeps only the new password after a move to another address and a reset', async () => {
    const asker = await accountWithBoth()
    const earlierReset = await reset(email)
    await nextSecond()
    const link = await askToChange(asker, newAddress())

    // Opened without a session here.
    expect((await open(link)).headers.get('location')).toBe(`${SITE}/app/settings/profile`)
    expect(await getAuth().getSession(asker)).toBeNull()
    expect((await getAuth().getSession(await signInWithGoogle('asker', true)))?.user.email).toBe(
      email,
    )

    // A second change is asked for before the reset.
    const back = cookiesFrom(await signInTo(newAddress(), OWNER_PASSWORD))
    const second = await askToChange(back, `third-${email}`)

    const token = new URL((await reset(newAddress()))?.actionUrl ?? '').pathname.split('/').at(-1)
    const chosen = { newPassword: 'made-up-final-password', token: token ?? '' }
    expect((await getAuth().resetPassword(chosen, new Headers())).status).toBe(200)

    expect(await getAuth().getSession(back)).toBeNull()
    expect((await signInTo(newAddress(), OWNER_PASSWORD)).status).toBe(401)
    expect((await open(second)).headers.get('location')).toBe(`${SITE}/sign-in?error=link_expired`)
    const old = new URL(earlierReset?.actionUrl ?? '').pathname.split('/').at(-1) ?? ''
    const retry = await getAuth().resetPassword(
      { newPassword: OTHER_PASSWORD, token: old },
      new Headers(),
    )
    expect(retry.status).toBe(400)
    const owner = cookiesFrom(await signInTo(newAddress(), chosen.newPassword))
    expect((await getAuth().getSession(owner))?.user.email).toBe(newAddress())
  })

  it('keeps an ordinary person signed in, with their password, and Google at the new address', async () => {
    const here = await accountWithBoth()
    const elsewhere = cookiesFrom(await signInTo(email, OWNER_PASSWORD))
    await nextSecond()
    const link = await askToChange(here, newAddress())
    expect((await getAuth().getSession(here))?.user.email).toBe(email)

    await open(link, here)

    const session = await getAuth().getSession(here)
    expect(session?.user.email).toBe(newAddress())
    expect(await getAuth().getSession(elsewhere)).toBeNull()
    expect((await signInTo(newAddress(), OWNER_PASSWORD)).status).toBe(200)
    const google = await signInWithGoogle('new-google', true, newAddress())
    expect((await getAuth().getSession(google))?.user.id).toBe(session?.user.id)
  })

  it('changes nothing when someone else has the address by the time the link is opened', async () => {
    const here = await accountWithBoth()
    await nextSecond()
    const link = await askToChange(here, newAddress())
    await getAuth().signUp({ email: newAddress(), name: 'Person' }, new Headers())

    expect((await open(link)).headers.get('location')).toBe(`${SITE}/sign-in?error=link_expired`)
    // Someone who is signed in goes back to the settings page, which explains it.
    expect((await open(link, here)).headers.get('location')).toBe(
      `${SITE}/app/settings/profile?error=link_expired`,
    )

    expect((await getAuth().getSession(here))?.user.email).toBe(email)
    const google = await signInWithGoogle('asker', true)
    expect((await getAuth().getSession(google))?.user.email).toBe(email)
  })

  it('asks someone who is signed in to another account to sign out first', async () => {
    const owner = email
    const here = await accountWithBoth()
    await nextSecond()
    const link = await askToChange(here, newAddress())
    email = `other-${owner}`
    const other = await signInWithGoogle('other', true)

    const page = new URL((await open(link, other)).headers.get('location') ?? '')
    expect(page.toString()).toBe(`${SITE}/app/settings/profile?error=other_account`)
    expect((await getAuth().getSession(other))?.user.email).toBe(email)
    expect((await getAuth().getSession(here))?.user.email).toBe(owner)
    expect(addressLinkNotice('other_account')).toContain('Sign out, then open the link again.')
    for (const dead of ['link_expired', 'TOKEN_EXPIRED', 'INVALID_TOKEN', 'unknown']) {
      expect(addressLinkNotice(dead)).toContain('no longer works')
    }
    expect(addressLinkNotice(undefined)).toBeUndefined()

    // After signing out, the same link works.
    await open(link)
    expect((await signInTo(`new-${owner}`, OWNER_PASSWORD)).status).toBe(200)
  })

  it('lets a person who only used Google choose a password at the new address', async () => {
    const here = await signInWithGoogle('google-only', true)
    const id = (await getAuth().getSession(here))?.user.id
    // Opened on another device, which has no session.
    await open(await askToChange(here, newAddress()))
    expect(await getAuth().getSession(here)).toBeNull()

    await openLink(await reset(newAddress()))

    const session = cookiesFrom(await signInTo(newAddress(), OWNER_PASSWORD))
    expect((await getAuth().getSession(session))?.user.id).toBe(id)
  })
})
