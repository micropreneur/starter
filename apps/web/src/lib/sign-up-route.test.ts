import { readdirSync, readFileSync } from 'node:fs'
import type { EmailMessage } from '@micropreneur/email'
import { Miniflare } from 'miniflare'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Each test hashes several real passwords, which takes seconds on a busy CI machine.
vi.setConfig({ testTimeout: 30_000 })

const SITE = 'http://localhost:3000'
const OWNER_PASSWORD = 'made-up-owner-password'
const worker = vi.hoisted(() => ({
  emails: [] as EmailMessage[],
  env: {
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
    BETTER_AUTH_URL: 'http://localhost:3000',
    GOOGLE_CLIENT_ID: 'made-up-client',
    GOOGLE_CLIENT_SECRET: 'made-up-secret',
  } as Record<string, unknown>,
  headers: new Headers(),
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
// Runs server functions directly, with `worker.headers` as the visitor's request headers.
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const builder = { handler: (run: unknown) => run, validator: () => builder }
    return builder
  },
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => worker.headers }))
vi.mock('../components/auth-forms', () => ({ WorkspaceOnboardingFields: () => null }))
vi.mock('../components/auth-page-shell', () => ({ AuthPageShell: () => null }))

import { Route as signUpRoute } from '../routes/api/sign-up'
import { Route as appRoute } from '../routes/app'
import { Route as onboardingRoute } from '../routes/onboarding'
import { getAuth } from './auth.server'
import { completeWorkspaceOnboarding } from './workspace.functions'

const migrationsDirectory = new URL('../../../../packages/db/migrations/', import.meta.url)

let miniflare: Miniflare
let database: D1Database
let email: string
let accountNumber = 0

beforeAll(async () => {
  miniflare = new Miniflare({
    d1Databases: ['DB'],
    modules: true,
    script: 'export default { fetch: () => new Response(null, { status: 404 }) }',
  })
  database = (await miniflare.getD1Database('DB')) as unknown as D1Database
  worker.env.DB = database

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
  email = `owner-${accountNumber}@example.com`
  worker.headers = new Headers()
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function post(route: unknown, path: string, body: unknown): Promise<Response> {
  const { options } = route as {
    options: {
      server: { handlers: { POST: (input: { request: Request }) => Promise<Response> } }
    }
  }
  return options.server.handlers.POST({
    request: new Request(`${SITE}${path}`, {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', origin: SITE },
      method: 'POST',
    }),
  })
}

/** Also sends fields that sign-up took before, which it must ignore. */
async function signUp(address = email) {
  // These tests sign up twice in a row, which the limit on emails would refuse.
  await database.prepare('DELETE FROM rate_limits').run()
  return post(signUpRoute, '/api/sign-up', {
    email: address,
    name: 'Owner',
    password: 'made-up-other-password',
    workspace: { name: 'Other Name', primaryGoal: 'launch', productType: 'saas' },
    workspaceName: 'Other Name',
  })
}

function personalWorkspace() {
  return database
    .prepare(
      `SELECT workspaces.name, workspaces.onboarding_completed_at AS setupAt,
        workspaces.updated_at AS updatedAt
      FROM workspaces JOIN users ON users.id = workspaces.created_by_user_id
      WHERE users.email = ?`,
    )
    .bind(email)
    .first<{ name: string; setupAt: number | null; updatedAt: number }>()
}

/** Waits for work the Worker finishes after it has answered, including work that work starts. */
async function settle() {
  while (worker.tasks.length > 0) await Promise.allSettled(worker.tasks.splice(0))
}

/** Chooses the owner's password with the newest emailed link, which confirms the address. */
async function confirmAddress() {
  await settle()
  const link = worker.emails.findLast(({ to }) => to === email)?.actionUrl ?? ''
  const token = new URL(link).pathname.split('/').at(-1) ?? ''
  const response = await getAuth().resetPassword(
    { newPassword: OWNER_PASSWORD, token },
    new Headers(),
  )
  expect(response.status).toBe(200)
}

/** Signs in as the visitor whose headers server functions read. */
async function signIn(password = OWNER_PASSWORD) {
  const response = await getAuth().signIn({ email, password }, new Headers())
  if (response.ok) worker.headers = cookiesFrom(response)
  return response.status
}

function cookiesFrom(response: Response) {
  const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0])
  return new Headers({ cookie: cookies.join('; ') })
}

/** Creating a workspace fails while `run` runs, as it would in a short database outage. */
async function whileWorkspacesFail(run: () => Promise<unknown>) {
  await database
    .prepare(
      `CREATE TRIGGER workspace_outage BEFORE INSERT ON workspaces
      BEGIN SELECT RAISE(ABORT, 'made-up outage'); END`,
    )
    .run()
  try {
    await run()
  } finally {
    await database.prepare('DROP TRIGGER workspace_outage').run()
  }
}

/** The whole Google sign-in, with Google's token answer made up here. */
async function signInWithGoogle() {
  const start = await getAuth().signInSocial(
    { callbackUrl: `${SITE}/app`, provider: 'google' },
    new Headers({ origin: SITE }),
  )
  const { url } = (await start.json()) as { url: string }
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const claims = { email, email_verified: true, name: 'Owner', sub: `google-${email}` }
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
    return await getAuth().handleRequest(new Request(callback, { headers: cookiesFrom(start) }))
  } finally {
    google.mockRestore()
  }
}

/** What `/onboarding` loads for the signed-in visitor, or the error or redirect it throws. */
function openOnboarding(callbackUrl?: string) {
  const { beforeLoad } = onboardingRoute.options as unknown as {
    beforeLoad: (input: { search: { callbackUrl?: string } }) => Promise<{
      next: string
      workspace: { id: string; name: string }
    }>
  }
  return beforeLoad({ search: { callbackUrl } })
}

/** Everything in an answer except values that are new for every request. */
async function comparable(response: Response) {
  const body = JSON.stringify(await response.json(), (key, value) =>
    ['createdAt', 'id', 'updatedAt'].includes(key) ? typeof value : value,
  )
  return { body, headers: [...response.headers], status: response.status }
}

const unnamed = { workspace: { name: "Owner's workspace", onboardingComplete: false } }

describe('POST /api/sign-up', () => {
  it('leaves the workspace name and setup to the owner, whoever signed up first', async () => {
    const response = await signUp()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: true })
    await signUp()
    expect(await personalWorkspace()).toMatchObject({ name: "Owner's workspace", setupAt: null })

    await confirmAddress()
    expect(await signIn()).toBe(200)
    await expect(openOnboarding()).resolves.toMatchObject(unnamed)

    await completeWorkspaceOnboarding({ data: { name: 'Owner Labs' } })
    expect(await personalWorkspace()).toMatchObject({
      name: 'Owner Labs',
      setupAt: expect.any(Number),
    })
  })

  it.each([
    ['the same address', (address: string) => address],
    ['the address in capitals', (address: string) => address.toUpperCase()],
  ])('leaves an existing account as it was for %s', async (_name, spell) => {
    await signUp()
    await confirmAddress()
    await signIn()
    await completeWorkspaceOnboarding({ data: { name: 'Owner Labs' } })
    const before = await personalWorkspace()

    expect((await signUp(spell(email))).status).toBe(200)

    expect(await personalWorkspace()).toEqual(before)
    expect(await signIn('made-up-other-password')).toBe(401)
    expect(await signIn()).toBe(200)
  })

  it('gives the same answer for a new, an unconfirmed and a confirmed address', async () => {
    const created = await comparable(await signUp())
    expect(await comparable(await signUp())).toEqual(created)
    await confirmAddress()
    expect(await comparable(await signUp())).toEqual(created)
  })

  it('does not report a refused sign-up as a success', async () => {
    const refusal = Response.json({ message: 'Refused' }, { status: 422 })
    vi.spyOn(getAuth(), 'signUp').mockResolvedValueOnce(refusal)

    const response = await signUp()

    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ message: 'Refused' })
  })

  it('passes on every cookie the provider sets, and nothing else', async () => {
    const cookies = ['session=made-up; Path=/; HttpOnly', 'cache=made-up; Path=/']
    const accepted = Response.json({ token: 'made-up' }, { headers: { 'x-provider': 'made-up' } })
    for (const cookie of cookies) accepted.headers.append('set-cookie', cookie)
    vi.spyOn(getAuth(), 'signUp').mockResolvedValueOnce(accepted)

    const response = await signUp()

    expect(response.headers.getSetCookie()).toEqual(cookies)
    expect(response.headers.has('x-provider')).toBe(false)
    expect(await response.json()).toEqual({ status: true })
  })
})

describe('the setup step', () => {
  it('leads on to the page the person came for, on this site only', async () => {
    await signUp()
    await confirmAddress()
    await signIn()
    for (const [callbackUrl, next] of [
      ['/app/registry?q=desk', '/app/registry?q=desk'],
      ['https://other.example/', '/app'],
      ['//other.example/', '/app'],
      [undefined, '/app'],
    ]) {
      await expect(openOnboarding(callbackUrl)).resolves.toMatchObject({ next })
    }

    const { beforeLoad } = appRoute.options as unknown as {
      beforeLoad: (input: { location: { href: string } }) => Promise<unknown>
    }
    const href = '/app/registry?q=desk'
    await expect(beforeLoad({ location: { href } })).rejects.toMatchObject({
      options: { search: { callbackUrl: href }, to: '/onboarding' },
    })
  })
})

describe('an account whose personal workspace could not be created', () => {
  it('reaches onboarding after signing up again and confirming its address', async () => {
    await whileWorkspacesFail(() => expect(signUp()).rejects.toThrow('made-up outage'))
    expect(await personalWorkspace()).toBeNull()

    expect((await signUp()).status).toBe(200)
    expect(await personalWorkspace()).toBeNull()

    await confirmAddress()
    expect(await signIn()).toBe(200)
    await expect(openOnboarding()).resolves.toMatchObject(unnamed)
    const created = await personalWorkspace()
    await expect(openOnboarding()).resolves.toMatchObject(unnamed)
    expect(await personalWorkspace()).toEqual(created)
  })

  it('reaches onboarding after signing in with Google', async () => {
    await whileWorkspacesFail(signInWithGoogle)
    expect(
      await database.prepare('SELECT name FROM users WHERE email = ?').bind(email).first(),
    ).toEqual({ name: 'Owner' })
    expect(await personalWorkspace()).toBeNull()

    const response = await signInWithGoogle()
    expect(response.headers.get('location')).toBe(`${SITE}/app`)
    worker.headers = cookiesFrom(response)

    await expect(openOnboarding()).resolves.toMatchObject(unnamed)
  })
})

it('keeps an inactive membership closed', async () => {
  await signUp()
  await confirmAddress()
  await signIn()
  await database
    .prepare(
      `UPDATE workspace_members SET status = 'inactive'
      WHERE user_id = (SELECT id FROM users WHERE email = ?)`,
    )
    .bind(email)
    .run()

  // The outage would show if the visit tried to create anything.
  await whileWorkspacesFail(() =>
    expect(openOnboarding()).rejects.toMatchObject({ reason: 'membership_inactive' }),
  )
})
