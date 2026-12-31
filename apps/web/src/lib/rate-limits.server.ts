import { waitUntil } from 'cloudflare:workers'
import type { EmailMessage, EmailPort } from '@micropreneur/email'

import type { WebEnv } from '../env'

/** Where the counts are, and the secret that hides whose they are. */
type LimitsEnv = Pick<WebEnv, 'BETTER_AUTH_SECRET' | 'DB'>

/**
 * Limits counted in D1, which every running copy of the Worker shares. Cloudflare's rate limit
 * binding counts per location and for at most a minute, so it only slows down a single sender
 * (see `auth-rate-limit.server.ts`).
 */
interface Limit {
  max: number
  name: string
  seconds: number
}

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Used for each path when the Worker has no `AUTH_RATE_LIMITER` binding. */
const requestsPerSender: Limit = { max: 10, name: 'requests', seconds: MINUTE }

/**
 * People at one event or school often share a network, so this leaves room for a group. The limit per
 * address is what protects each person who receives the emails.
 */
const emailRequestsPerSender: Limit = { max: 100, name: 'email-sender', seconds: HOUR }
const emailRequestsPerAddress: Limit[] = [
  { max: 1, name: 'email-minute', seconds: MINUTE },
  { max: 5, name: 'email-hour', seconds: HOUR },
]
/**
 * A backstop that must never drop an email someone was told is on its way. Two forms can send the
 * same email, and one period here can touch two of theirs, as they start at other times. That makes
 * four times the request limits, and a new Google account can add one more.
 */
const deliveredEmailsPerAddress: Limit[] = [
  { max: 6, name: 'delivered-minute', seconds: MINUTE },
  { max: 24, name: 'delivered-hour', seconds: HOUR },
]
const addressChangesPerPerson: Limit = { max: 5, name: 'address-changes', seconds: HOUR }

const wrongPasswordsPerSender: Limit = { max: 5, name: 'password', seconds: 15 * MINUTE }
const wrongPasswordsPerAccount: Limit = { max: 20, name: 'password-all', seconds: 10 * MINUTE }
const wrongPasswordsPerSession: Limit = { max: 5, name: 'password-user', seconds: 15 * MINUTE }

const KNOWN_SENDER_SECONDS = 30 * DAY

/** Old counts removed whenever a new one starts, so the table shrinks faster than it grows. */
const REMOVED_AT_ONCE = 100

type EmailRequest = 'change' | 'reset' | 'verify'

function tooManyTriesMessage(seconds: number): string {
  const [amount, unit] = seconds <= 90 ? [seconds, 'second'] : [Math.ceil(seconds / 60), 'minute']
  return `Too many tries. Try again in ${amount} ${unit}${amount === 1 ? '' : 's'}.`
}

export function tooManyTriesResponse(retryAfterSeconds: number): Response {
  return Response.json(
    { error: 'rate_limited', message: tooManyTriesMessage(retryAfterSeconds) },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } },
  )
}

/**
 * The network address a request came from. One IPv6 customer normally holds a whole /64, so
 * only that part counts.
 */
export function senderAddress(request: Request): string {
  const address = request.headers.get('CF-Connecting-IP')?.trim().toLowerCase() || 'unknown'
  if (!address.includes(':') || address.includes('.')) return address
  const [head = '', tail] = address.split('::')
  const start = head ? head.split(':') : []
  const end = tail ? tail.split(':') : []
  const missing = tail === undefined ? 0 : Math.max(0, 8 - start.length - end.length)
  const groups = [...start, ...Array<string>(missing).fill('0'), ...end]
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`
}

export async function limitRequests(
  env: LimitsEnv,
  subject: string,
): Promise<Response | undefined> {
  const { wait } = await take(env.DB, requestsPerSender, await digest(env, subject))
  return wait === undefined ? undefined : tooManyTriesResponse(wait)
}

/**
 * Counts a request for an email to an address. Call it before looking for an account, and answer
 * with what it returns: every address is counted, so the answer says nothing about accounts.
 */
export async function limitEmailRequest(
  env: LimitsEnv,
  request: Request,
  kind: EmailRequest,
  email: string,
): Promise<Response | undefined> {
  const sender = await take(
    env.DB,
    emailRequestsPerSender,
    await digest(env, senderAddress(request)),
  )
  if (sender.wait !== undefined) return tooManyTriesResponse(sender.wait)
  const address = await takeAll(
    env.DB,
    emailRequestsPerAddress,
    `${kind}:${await digestEmail(env, email)}`,
  )
  if (address.wait === undefined) return undefined
  // Repeats for one address must not use up what the others on this network may ask for.
  await orLog(() => giveBack(env.DB, [sender]))
  return tooManyTriesResponse(address.wait)
}

/**
 * Like `limitEmailRequest`, for the email that asks an address to agree to a change. It also counts
 * the person who asks, because the address may belong to someone else.
 */
export async function limitAddressChange(
  env: LimitsEnv,
  request: Request,
  userId: string,
  newEmail: string,
): Promise<Response | undefined> {
  const person = await take(env.DB, addressChangesPerPerson, userId)
  if (person.wait !== undefined) return tooManyTriesResponse(person.wait)
  const refusal = await limitEmailRequest(env, request, 'change', newEmail)
  if (refusal) await orLog(() => giveBack(env.DB, [person]))
  return refusal
}

/**
 * Holds every email to a limit per recipient, whichever code asks for it to be sent. One over the
 * limit is dropped with a log line, because reporting it would show that an account exists.
 */
export function limitDeliveredEmails(env: LimitsEnv, email: EmailPort): EmailPort {
  return {
    provider: email.provider,
    async send(message: EmailMessage) {
      let wait: number | undefined
      // The email may already be promised, so a count that fails must not stop it.
      await orLog(async () => {
        const subject = `${message.template}:${await digestEmail(env, message.to)}`
        wait = (await takeAll(env.DB, deliveredEmailsPerAddress, subject)).wait
      })
      if (wait === undefined) return email.send(message)
      console.warn(`Email not sent: too many "${message.template}" emails to one address.`)
      return { id: 'not-sent' }
    },
  }
}

/**
 * Runs a sign-in within the limits on wrong passwords. Each try is counted before the password is
 * checked, so tries sent at the same moment cannot slip past, and is given back if it was right.
 *
 * The limit for the whole account stops guessing from many networks. It could also keep the owner
 * out, so it passes over networks the owner signed in from before, and an emailed password reset
 * lifts it (`liftPasswordLimits`).
 */
export async function limitSignIn(
  env: LimitsEnv,
  request: Request,
  email: string,
  signIn: () => Promise<Response>,
): Promise<Response> {
  const account = await digestEmail(env, email)
  const sender = `${account}:${await digest(env, senderAddress(request))}`

  const senderTry = await take(env.DB, wrongPasswordsPerSender, sender)
  if (senderTry.wait !== undefined) return tooManyTriesResponse(senderTry.wait)
  const tries = [senderTry]

  if (!(await isMarked(env.DB, [`known:${sender}`, `lifted:${account}`]))) {
    const accountTry = await take(env.DB, wrongPasswordsPerAccount, account)
    if (accountTry.wait !== undefined) {
      await giveBack(env.DB, tries)
      return tooManyTriesResponse(accountTry.wait)
    }
    tries.push(accountTry)
  }

  const response = await signIn()
  await orLog(async () => {
    if (response.status !== 401) await giveBack(env.DB, tries)
    if (!response.ok) return
    await env.DB.prepare('DELETE FROM rate_limits WHERE key = ?')
      .bind(`${wrongPasswordsPerSender.name}:${sender}`)
      .run()
    await mark(env.DB, `known:${sender}`, KNOWN_SENDER_SECONDS)
  })
  return response
}

/** Whoever sets a new password through the emailed link can sign in with it at once. */
export async function liftPasswordLimits(env: LimitsEnv, email: string): Promise<void> {
  const account = await digestEmail(env, email)
  const senders = `${wrongPasswordsPerSender.name}:${account}`
  await env.DB
    // Every key that starts with `senders:`, as ";" follows ":". D1 refuses a LIKE this long.
    .prepare('DELETE FROM rate_limits WHERE key >= ? AND key < ?')
    .bind(`${senders}:`, `${senders};`)
    .run()
  await mark(env.DB, `lifted:${account}`, wrongPasswordsPerAccount.seconds)
}

/** The current password, asked for again while signed in. Only the session's holder can use this up. */
export async function limitPasswordConfirmation(
  env: LimitsEnv,
  userId: string,
  confirm: () => Promise<Response>,
): Promise<Response> {
  const counted = await take(env.DB, wrongPasswordsPerSession, userId)
  if (counted.wait !== undefined) return tooManyTriesResponse(counted.wait)
  const response = await confirm()
  if (response.ok) await orLog(() => giveBack(env.DB, [counted]))
  return response
}

/** Like `limitEmailRequest`, for an email that is sent only if `send` succeeds. */
export async function limitDeletionEmail(
  env: LimitsEnv,
  userId: string,
  send: () => Promise<Response>,
): Promise<Response> {
  const { tries, wait } = await takeAll(env.DB, emailRequestsPerAddress, `delete:${userId}`)
  if (wait !== undefined) return tooManyTriesResponse(wait)
  const response = await send()
  if (!response.ok) await orLog(() => giveBack(env.DB, tries))
  return response
}

/**
 * Removes some of the counts that no longer matter. This runs after the answer when a new count
 * starts, so the app needs no scheduled job and no visitor waits for it.
 */
async function removeOldCounts(database: D1Database) {
  await database
    .prepare(
      `DELETE FROM rate_limits WHERE key IN (
        SELECT key FROM rate_limits WHERE resets_at <= ? ORDER BY resets_at LIMIT ?
      )`,
    )
    .bind(Date.now(), REMOVED_AT_ONCE)
    .run()
}

interface CountedTry {
  key: string
  resetsAt: number
  /** Seconds until the next try. Only set when this one is over the limit. */
  wait?: number
}

/** Counts one try in a single statement, so tries at the same moment are all counted. */
async function take(database: D1Database, limit: Limit, subject: string): Promise<CountedTry> {
  const now = Date.now()
  const key = `${limit.name}:${subject}`
  const row = await database
    .prepare(
      `INSERT INTO rate_limits (key, count, resets_at) VALUES (?1, 1, ?2)
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN resets_at <= ?3 THEN 1 ELSE count + 1 END,
        resets_at = CASE WHEN resets_at <= ?3 THEN ?2 ELSE resets_at END
      RETURNING count, resets_at AS resetsAt`,
    )
    .bind(key, now + limit.seconds * 1000, now)
    .first<{ count: number; resetsAt: number }>()
  if (!row) throw new Error('The try could not be counted.')
  if (row.count === 1) waitUntil(orLog(() => removeOldCounts(database)))
  if (row.count <= limit.max) return { key, resetsAt: row.resetsAt }
  return { key, resetsAt: row.resetsAt, wait: secondsUntil(row.resetsAt, now) }
}

/**
 * Stops at the first limit that is used up and gives back the ones before it, so a refused try counts
 * towards no other limit.
 * The wait is the longest of all limits that are used up.
 */
async function takeAll(database: D1Database, limits: Limit[], subject: string) {
  const tries: CountedTry[] = []
  for (const limit of limits) {
    const counted = await take(database, limit, subject)
    if (counted.wait !== undefined) {
      if (tries.length > 0) await orLog(() => giveBack(database, tries))
      return { tries, wait: await longestWait(database, limits, subject, counted.wait) }
    }
    tries.push(counted)
  }
  return { tries, wait: undefined }
}

async function longestWait(
  database: D1Database,
  limits: Limit[],
  subject: string,
  shortest: number,
) {
  const now = Date.now()
  const statement = database.prepare(
    'SELECT resets_at AS resetsAt FROM rate_limits WHERE key = ? AND count >= ? AND resets_at > ?',
  )
  const results = await database.batch<{ resetsAt: number }>(
    limits.map(({ max, name }) => statement.bind(`${name}:${subject}`, max, now)),
  )
  const waits = results.flatMap(({ results: rows }) =>
    rows.map(({ resetsAt }) => secondsUntil(resetsAt, now)),
  )
  return Math.max(shortest, ...waits)
}

function secondsUntil(time: number, now: number) {
  return Math.max(1, Math.ceil((time - now) / 1000))
}

/** Leaves the count alone if a new period has started since the try was counted. */
async function giveBack(database: D1Database, tries: CountedTry[]) {
  const statement = database.prepare(
    'UPDATE rate_limits SET count = count - 1 WHERE key = ? AND resets_at = ? AND count > 0',
  )
  await database.batch(tries.map(({ key, resetsAt }) => statement.bind(key, resetsAt)))
}

/** For counting that a visitor's request does not depend on, so a failure must not turn into an error. */
async function orLog(count: () => Promise<void>) {
  try {
    await count()
  } catch (error) {
    console.error('The limits on tries could not be updated.', error)
  }
}

async function mark(database: D1Database, key: string, seconds: number) {
  await database
    .prepare(
      `INSERT INTO rate_limits (key, count, resets_at) VALUES (?1, 0, ?2)
      ON CONFLICT (key) DO UPDATE SET resets_at = ?2`,
    )
    .bind(key, Date.now() + seconds * 1000)
    .run()
}

async function isMarked(database: D1Database, keys: [string, string]) {
  const row = await database
    .prepare('SELECT 1 FROM rate_limits WHERE key IN (?, ?) AND resets_at > ? LIMIT 1')
    .bind(...keys, Date.now())
    .first()
  return row !== null
}

function digestEmail(env: LimitsEnv, email: string) {
  return digest(env, email.trim().toLowerCase())
}

/**
 * Keeps email and network addresses out of the table and the keys to one length. The secret is what
 * stops anyone who can read the table from trying every network address. Only local development
 * runs without one.
 */
async function digest(env: LimitsEnv, value: string) {
  if (!env.BETTER_AUTH_SECRET && !import.meta.env.DEV) {
    throw new Error('BETTER_AUTH_SECRET is required to count tries.')
  }
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(env.BETTER_AUTH_SECRET || 'local-development'),
    { hash: 'SHA-256', name: 'HMAC' },
    false,
    ['sign'],
  )
  const hash = await crypto.subtle.sign('HMAC', key, encoder.encode(value))
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
