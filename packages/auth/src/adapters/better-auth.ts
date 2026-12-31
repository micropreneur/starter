import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { accounts, createDb, sessions, users, verifications } from '@micropreneur/db'
import type { EmailPort, EmailTemplate } from '@micropreneur/email'
import { betterAuth } from 'better-auth'
import { createAuthMiddleware, isAPIError } from 'better-auth/api'
import { verifyJWT } from 'better-auth/crypto'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { and, eq, ne } from 'drizzle-orm'

import type { AuthPort, AuthSession, AuthUser, SignInInput, SignUpInput } from '../port'
import { UnauthorizedError } from '../port'

export interface BetterAuthAdapterOptions {
  database: D1Database
  baseUrl?: string
  secret?: string
  /**
   * Opt in to a well-known development-only signing secret when `secret` is
   * absent. The composition root must enable this only for local origins;
   * without it, a missing secret throws instead of deploying a known key.
   */
  allowLocalDevelopmentSecret?: boolean
  defer?: (task: Promise<unknown>) => void
  email?: EmailPort
  googleClientId?: string
  googleClientSecret?: string
  beforeUserDelete?: (user: AuthUser) => Promise<void>
  onPasswordReset?: (user: AuthUser) => Promise<void>
  onUserCreated?: (user: AuthUser) => Promise<void>
  requireEmailVerification?: boolean
}

/** The app page where someone chooses a password after opening an emailed link. */
const PASSWORD_PAGE_PATH = '/reset-password'

/** Shows a short explanation for the `error` code in its address. */
const SIGN_IN_PATH = '/sign-in'

const LOCAL_DEVELOPMENT_SECRET = 'starter-local-development-secret-change-me'

function resolveSecret(options: BetterAuthAdapterOptions): string {
  if (options.secret) return options.secret
  if (options.allowLocalDevelopmentSecret) return LOCAL_DEVELOPMENT_SECRET
  throw new Error(
    'BETTER_AUTH_SECRET is required. Set it in apps/web/.dev.vars for local development or as a Worker secret (`wrangler secret put BETTER_AUTH_SECRET`) before deploying.',
  )
}

export function createBetterAuthAdapter(options: BetterAuthAdapterOptions): AuthPort {
  const baseURL = options.baseUrl ?? 'http://localhost:3000'
  const secret = resolveSecret(options)
  const google = resolveGoogleProvider(options)
  const database = createDb(options.database)
  const auth = betterAuth({
    baseURL,
    databaseHooks: {
      user: {
        create: {
          after: async (user, context) => {
            await options.onUserCreated?.(toAuthUser(user))
            // The sign-up hook below covers email sign-up. A provider that reports an unconfirmed
            // address creates an account that cannot sign in until this link is used.
            if (options.requireEmailVerification && context?.path !== '/sign-up/email') {
              await deferConfirmation(user.email)
            }
          },
        },
        update: {
          before: async (changes, context) => {
            if (!changes.email || context?.path !== '/verify-email') return
            // The provider has checked this link by now, and is about to move the account.
            const link = await verifyJWT(context.query?.token, secret)
            const userId = String(link?.userId)
            // Checked before anything is ended, so that a refused link changes nothing.
            if (
              !(await isNewerThanPassword(link?.iat, userId)) ||
              (await belongsToAnother(changes.email, userId))
            ) {
              // The sign-in page sends someone who is signed in elsewhere, so they go back instead.
              const { callbackURL } = context.query as { callbackURL?: string }
              const back = context.context.session && callbackURL ? callbackURL : SIGN_IN_PATH
              const page = new URL(back, baseURL)
              page.searchParams.set('error', 'link_expired')
              throw context.redirect(page.toString())
            }
            await leaveOnlyPassword(userId, context.context.session?.session.token)
          },
        },
      },
    },
    database: drizzleAdapter(database, {
      provider: 'sqlite',
      schema: {
        account: accounts,
        session: sessions,
        user: users,
        verification: verifications,
      },
    }),
    emailAndPassword: {
      enabled: true,
      // The link reached the mailbox, so choosing a password with it also confirms the address.
      onPasswordReset: async ({ user }) => {
        if (!user.emailVerified) {
          await database.batch([
            database
              .delete(accounts)
              .where(and(eq(accounts.userId, user.id), ne(accounts.providerId, 'credential'))),
            database.delete(sessions).where(eq(sessions.userId, user.id)),
            database.update(users).set({ emailVerified: true }).where(eq(users.id, user.id)),
          ])
        }
        // The password is stored and the link is used up, so nothing here may fail the reset.
        try {
          await options.onPasswordReset?.(toAuthUser(user))
        } catch (error) {
          console.error('The work after a password reset could not be finished.', error)
        }
        if (user.emailVerified) return
        await sendEmail(options, {
          recipient: { email: user.email, name: user.name },
          template: 'welcome',
        })
      },
      requireEmailVerification: options.requireEmailVerification ?? false,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: options.email
        ? async ({ user, url }) => {
            await sendEmail(options, {
              actionUrl: url,
              recipient: { email: user.email, name: user.name },
              template: user.emailVerified ? 'reset_password' : 'verify_email',
            })
          }
        : undefined,
    },
    emailVerification: options.email
      ? {
          afterEmailVerification: async (user) => {
            await sendEmail(options, {
              recipient: { email: user.email, name: user.name },
              template: 'welcome',
            })
          },
          autoSignInAfterVerification: false,
          // A plain confirmation link, which asks for no password, ends here. Drop every way to sign
          // in that was added before the address was confirmed; a password reset adds a new one.
          beforeEmailVerification: async (user) => {
            await database.batch([
              database.delete(accounts).where(eq(accounts.userId, user.id)),
              database.delete(sessions).where(eq(sessions.userId, user.id)),
            ])
          },
          sendOnSignIn: false,
          // The sign-up hook below sends it instead, for new and unconfirmed accounts alike.
          sendOnSignUp: false,
          sendVerificationEmail: async ({ user, url }) => {
            if (!user.emailVerified) {
              await sendConfirmation(user.email, new URL(url).searchParams.get('callbackURL'))
              return
            }
            // A confirmed account is changing to this address. Its name is left out, because the
            // person who reads this may not be the one who asked.
            await sendEmail(options, {
              actionUrl: url,
              recipient: { email: user.email },
              template: 'change_email',
            })
          },
        }
      : undefined,
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/callback/:id' || ctx.path === '/verify-email') {
          const address = redirectWithAppCode(ctx.context.returned, baseURL)
          if (address) throw ctx.redirect(address)
          return
        }
        if (ctx.path !== '/sign-up/email' || ctx.context.returned instanceof Error) return
        const { callbackURL, email } = ctx.body as { callbackURL?: string; email: string }
        await deferConfirmation(email, callbackURL)
      }),
    },
    plugins: [tanstackStartCookies()],
    secret,
    socialProviders: google
      ? {
          // No session before the address is confirmed.
          google: { ...google, requireEmailVerification: options.requireEmailVerification },
        }
      : undefined,
    trustedOrigins: [baseURL],
    user: {
      changeEmail: {
        enabled: true,
      },
      deleteUser: {
        beforeDelete: options.beforeUserDelete
          ? async (user) => {
              await options.beforeUserDelete?.(toAuthUser(user))
            }
          : undefined,
        enabled: true,
        sendDeleteAccountVerification: options.email
          ? async ({ user, url }) => {
              await sendEmail(options, {
                actionUrl: url,
                recipient: { email: user.email, name: user.name },
                template: 'delete_account',
              })
            }
          : undefined,
      },
    },
  })

  /**
   * Emails an unconfirmed account a single-use link to the page that asks for its password. Nothing
   * entered before the address is confirmed can sign in afterwards, whoever entered it.
   */
  async function sendConfirmation(email: string, callbackUrl?: string | null) {
    const [user] = await database
      .select({ emailVerified: users.emailVerified })
      .from(users)
      .where(eq(users.email, email.toLowerCase()))
      .limit(1)
    if (!user || user.emailVerified) return

    const page = new URL(PASSWORD_PAGE_PATH, baseURL)
    const next = new URL(callbackUrl || '/sign-in', baseURL)
    if (next.origin === page.origin) {
      page.searchParams.set('callbackUrl', `${next.pathname}${next.search}${next.hash}`)
    }
    await auth.api.requestPasswordReset({ body: { email, redirectTo: page.toString() } })
  }

  /** Whether a change-of-address link was asked for after the account's password was last set. */
  async function isNewerThanPassword(issuedAt: number | undefined, userId: string) {
    const [password] = await database
      .select({ setAt: accounts.updatedAt })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, 'credential')))
      .limit(1)
    // Links carry whole seconds.
    return !password || (issuedAt ?? 0) > Math.floor(password.setAt.getTime() / 1000)
  }

  /** Someone else may have signed up with the address since the link was sent. */
  async function belongsToAnother(email: string, userId: string) {
    const [other] = await database
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email.toLowerCase()), ne(users.id, userId)))
      .limit(1)
    return other !== undefined
  }

  /**
   * The mailbox now decides who can get into the account. Ends linked accounts, unused emailed
   * links and every session but the current one, so that a password reset leaves no other way in.
   */
  async function leaveOnlyPassword(userId: string, currentSessionToken = '') {
    await database.batch([
      database
        .delete(accounts)
        .where(and(eq(accounts.userId, userId), ne(accounts.providerId, 'credential'))),
      database.delete(verifications).where(eq(verifications.value, userId)),
      database
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), ne(sessions.token, currentSessionToken))),
    ])
  }

  /** Sends it after the answer, which keeps the timing of the answer the same for every address. */
  async function deferConfirmation(email: string, callbackUrl?: string) {
    if (!options.email) return
    const task = sendConfirmation(email, callbackUrl).catch((error) => {
      console.error('The confirmation email could not be sent.', error)
    })
    if (options.defer) options.defer(task)
    else await task
  }

  const getSession = async (headers: Headers): Promise<AuthSession | null> => {
    const result = await auth.api.getSession({ headers })
    if (!result) return null
    // An unconfirmed account is treated as signed out.
    if (options.requireEmailVerification && !result.user.emailVerified) return null

    return {
      expiresAt: result.session.expiresAt,
      user: toAuthUser(result.user),
    }
  }

  return {
    provider: 'betterauth',
    getSession,
    async getUser(headers) {
      return (await getSession(headers))?.user ?? null
    },
    async requireUser(headers) {
      const user = (await getSession(headers))?.user
      if (!user) throw new UnauthorizedError()
      return user
    },
    signIn(input: SignInInput, headers: Headers) {
      return auth.api.signInEmail({
        asResponse: true,
        body: input,
        headers,
      })
    },
    signInSocial(input, headers) {
      if (!google) {
        return Promise.resolve(
          Response.json({ error: 'Google OAuth is not configured.' }, { status: 501 }),
        )
      }
      return auth.api.signInSocial({
        asResponse: true,
        body: {
          callbackURL: input.callbackUrl,
          errorCallbackURL: input.errorCallbackUrl,
          provider: input.provider,
        },
        headers,
      })
    },
    signUp(input: SignUpInput, headers: Headers) {
      return auth.api.signUpEmail({
        asResponse: true,
        body: {
          callbackURL: input.callbackUrl,
          email: input.email,
          name: input.name,
          // The provider requires one. The owner chooses theirs when confirming the address.
          password: input.password ?? `${crypto.randomUUID()}${crypto.randomUUID()}`,
        },
        headers,
      })
    },
    signOut(headers: Headers) {
      return auth.api.signOut({ asResponse: true, headers })
    },
    sendVerificationEmail(email, callbackUrl, headers) {
      return auth.api.sendVerificationEmail({
        asResponse: true,
        body: { callbackURL: callbackUrl, email },
        headers,
      })
    },
    requestPasswordReset(input, headers) {
      return auth.api.requestPasswordReset({
        asResponse: true,
        body: { email: input.email, redirectTo: input.redirectTo },
        headers,
      })
    },
    async getPasswordLinkAccount(token) {
      const { internalAdapter } = await auth.$context
      const link = await internalAdapter.findVerificationValue(`reset-password:${token}`)
      if (!link || link.expiresAt < new Date()) return null
      const user = await internalAdapter.findUserById(link.value)
      return user && { confirmed: user.emailVerified, email: user.email }
    },
    resetPassword(input, headers) {
      return auth.api.resetPassword({
        asResponse: true,
        body: { newPassword: input.newPassword, token: input.token },
        headers,
      })
    },
    updateUser(input, headers) {
      return auth.api.updateUser({ asResponse: true, body: input, headers })
    },
    changeEmail(input, headers) {
      return auth.api.changeEmail({
        asResponse: true,
        body: { callbackURL: input.callbackUrl, newEmail: input.newEmail },
        headers,
      })
    },
    changePassword(input, headers) {
      return auth.api.changePassword({
        asResponse: true,
        body: { ...input, revokeOtherSessions: true },
        headers,
      })
    },
    async listAccounts(headers) {
      const linked = await auth.api.listUserAccounts({ headers })
      return linked.map((account) => ({ provider: account.providerId }))
    },
    deleteUser(input, headers) {
      return auth.api.deleteUser({
        asResponse: true,
        body: { callbackURL: input.callbackUrl, password: input.password },
        headers,
      })
    },
    handleRequest(request: Request) {
      return auth.handler(request)
    },
  }
}

/**
 * The app's own codes for some reasons the provider gives. The first two share one, whether the
 * address belongs to an account or not: the person has not always proven that the address is theirs,
 * so the answer must not tell them which it was.
 */
const appErrorCodes = new Map([
  ['account_not_linked', 'address_not_confirmed'],
  ['email_not_verified', 'address_not_confirmed'],
  // A link that changes the address of another account than the one signed in here.
  ['INVALID_USER', 'other_account'],
])

/** The address to use instead, if the answer sends someone on with one of the codes above. */
function redirectWithAppCode(answer: unknown, baseURL: string): string | undefined {
  if (!isAPIError(answer)) return undefined
  const location = new Headers(answer.headers).get('location')
  if (!location || !URL.canParse(location, baseURL)) return undefined
  const address = new URL(location, baseURL)
  const code = appErrorCodes.get(address.searchParams.get('error') ?? '')
  if (!code) return undefined
  address.searchParams.set('error', code)
  return address.toString()
}

function resolveGoogleProvider(options: BetterAuthAdapterOptions) {
  if (Boolean(options.googleClientId) !== Boolean(options.googleClientSecret)) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured together.')
  }
  if (!options.googleClientId || !options.googleClientSecret) return undefined
  return { clientId: options.googleClientId, clientSecret: options.googleClientSecret }
}

async function sendEmail(
  options: BetterAuthAdapterOptions,
  message: {
    actionUrl?: string
    recipient: { email: string; name?: string }
    template: EmailTemplate
  },
) {
  if (!options.email) return
  const task = options.email.send({
    actionUrl: message.actionUrl,
    name: message.recipient.name,
    template: message.template,
    to: message.recipient.email,
  })
  if (options.defer) {
    options.defer(task)
    return
  }
  await task
}

function toAuthUser(user: {
  id: string
  email: string
  name: string
  image?: string | null
}): AuthUser {
  return {
    email: user.email,
    id: user.id,
    image: user.image,
    name: user.name,
  }
}
