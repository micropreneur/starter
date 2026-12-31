import { readdirSync, readFileSync } from 'node:fs'
import { Miniflare } from 'miniflare'
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from 'vitest'

import { Route as resetRequestRoute } from '../routes/api/request-password-reset'
import { Route as signInRoute } from '../routes/api/sign-in'
import { getAuth } from './auth.server'

/** What the tests of the limits share: the real routes and a real D1, with a clock they can move. */

export const SITE = 'http://localhost:3000'
export const PASSWORD = 'made-up-owner-password'
export const WRONG = 'made-up-wrong-password'
export const SECRET = 'made-up-secret-with-32-plus-characters'
export const HOME = '203.0.113.1'
export const MINUTE = 60_000

const migrationsDirectory = new URL('../../../../packages/db/migrations/', import.meta.url)

export let database: D1Database
export let email: string
export let accountNumber = 0
/** One line per email the local adapter "sent". */
export let sent: string[]

/** Call once per file with the object that file uses as the Worker's `env`. */
export function startLimitsDatabase(env: Record<string, unknown>) {
  let miniflare: Miniflare

  beforeAll(async () => {
    miniflare = new Miniflare({
      d1Databases: ['DB'],
      modules: true,
      script: 'export default { fetch: () => new Response(null, { status: 404 }) }',
    })
    database = (await miniflare.getD1Database('DB')) as unknown as D1Database
    env.DB = database
    env.BETTER_AUTH_SECRET = SECRET
    env.AUTH_RATE_LIMITER = { limit: async () => ({ success: true }) }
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

  afterAll(() => miniflare.dispose())

  beforeEach(async () => {
    accountNumber += 1
    email = `owner-${accountNumber}@example.com`
    sent = []
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation((line) => void sent.push(String(line)))
    await database.prepare('DELETE FROM rate_limits').run()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
}

/** Another made-up person in the same test. */
export function accountNumberedEmail(name: string) {
  email = `${name}-${accountNumber}@example.com`
}

/** Waits for work the app finishes after its answer, also on a busy machine. */
export const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 15_000 })

export function pass(milliseconds: number) {
  vi.setSystemTime(Date.now() + milliseconds)
}

export async function post(route: unknown, body: unknown, address = HOME, cookie = '') {
  const { options } = route as {
    options: {
      server: { handlers: { POST: (input: { request: Request }) => Promise<Response> } }
    }
  }
  return options.server.handlers.POST({
    request: new Request(`${SITE}/api/example`, {
      body: JSON.stringify(body),
      headers: {
        'CF-Connecting-IP': address,
        'content-type': 'application/json',
        cookie,
        origin: SITE,
      },
      method: 'POST',
    }),
  })
}

export const signIn = (password: string, address = HOME, account = email) =>
  post(signInRoute, { email: account, password }, address)
export const requestReset = (account = email, address = HOME) =>
  post(resetRequestRoute, { email: account, redirectTo: `${SITE}/reset-password` }, address)
export async function createAccount({ verified = true } = {}) {
  await getAuth().signUp({ email, name: 'Owner', password: PASSWORD }, new Headers())
  if (verified) {
    await database.prepare('UPDATE users SET email_verified = 1 WHERE email = ?').bind(email).run()
  }
  await eventually(() => expect(sent.some((line) => line.includes(email))).toBe(true))
  await database.prepare('DELETE FROM rate_limits').run()
  sent.length = 0
}

export function cookieFrom(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ')
}

export const statuses = (responses: Response[]) => responses.map(({ status }) => status)

export async function inTurn<T>(count: number, run: (index: number) => Promise<T>) {
  const results: T[] = []
  for (let index = 0; index < count; index += 1) results.push(await run(index))
  return results
}

export const allAtOnce = <T>(count: number, run: (index: number) => Promise<T>) =>
  Promise.all(Array.from({ length: count }, (_, index) => run(index)))

export async function expectRefusal(response: Response, seconds: number, words: string) {
  expect(response.status).toBe(429)
  expect(response.headers.get('Retry-After')).toBe(String(seconds))
  expect(await response.json()).toEqual({
    error: 'rate_limited',
    message: `Too many tries. Try again in ${words}.`,
  })
}
