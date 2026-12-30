import type { ComponentType, ReactElement, ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const SITE = 'https://app.example'
const ok = vi.hoisted(() => () => vi.fn(async (..._input: unknown[]) => Response.json({})))
const user = vi.hoisted(() => ({ email: 'user@example.com', id: 'user-1', name: 'User' }))
const auth = vi.hoisted(() => ({
  changeEmail: ok(),
  deleteUser: ok(),
  listAccounts: async () => [],
  requestPasswordReset: ok(),
  requireUser: async () => user,
  sendVerificationEmail: ok(),
  signInSocial: ok(),
  signUp: ok(),
}))
const billing = vi.hoisted(() => ({
  canDeleteAccount: async () => true,
  createCheckout: vi.fn(async (_input: unknown) => 'https://stripe.example/checkout'),
  createPortal: vi.fn(async (..._input: unknown[]) => 'https://stripe.example/portal'),
}))
const page = vi.hoisted(() => ({ data: {}, search: {} }))

vi.mock('cloudflare:workers', () => ({ env: { DB: {} } }))
vi.mock('@micropreneur/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@micropreneur/db')>()),
  createDb: () => ({}),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useLoaderData: () => page.data,
    useSearch: () => page.search,
  }),
  Link: () => null,
  redirect: (options: unknown) => options,
}))
vi.mock('../components/auth-forms', () => ({ SignInForm: () => null, SignUpForm: () => null }))
vi.mock('../components/account-settings', () => ({ ProfileSettings: () => null }))
vi.mock('../components/auth-page-shell', () => ({ AuthPageShell: () => null }))
vi.mock('./auth.functions', () => ({
  getAuthCapabilities: vi.fn(),
  getCurrentUser: async () => ({ id: 'user-1' }),
}))
vi.mock('./auth.server', () => ({ getAuth: () => auth }))
vi.mock('./billing.server', () => ({ getBilling: () => billing }))
// The tests of the limits cover these with a real database.
vi.mock('./auth-rate-limit.server', () => ({ enforceAuthRateLimit: async () => undefined }))
vi.mock('./rate-limits.server', () => ({
  limitAddressChange: async () => undefined,
  limitDeletionEmail: (_env: unknown, _userId: string, send: () => unknown) => send(),
  limitEmailRequest: async () => undefined,
  limitPasswordConfirmation: (_env: unknown, _userId: string, confirm: () => unknown) => confirm(),
}))
vi.mock('./turnstile.server', () => ({
  turnstileRejectedResponse: vi.fn(),
  verifyTurnstileChallenge: async () => true,
}))

import { Route as deleteAccount } from '../routes/api/account/delete'
import { Route as changeEmail } from '../routes/api/account/email'
import { Route as checkout } from '../routes/api/billing/checkout'
import { Route as portal } from '../routes/api/billing/portal'
import { Route as passwordReset } from '../routes/api/request-password-reset'
import { Route as sendVerification } from '../routes/api/send-verification'
import { Route as socialSignIn } from '../routes/api/sign-in-social'
import { Route as signUpRequest } from '../routes/api/sign-up'
import { Route as profileSettings } from '../routes/app.settings.profile'
import { Route as signIn } from '../routes/sign-in'
import { Route as signUp } from '../routes/sign-up'
import { safeAuthCallbackPath } from './auth-redirect'
import { buildAddresses, staysOnSite } from './return-address-cases'

async function post(route: unknown, body: unknown): Promise<Response> {
  const { options } = route as {
    options: {
      server: { handlers: { POST: (input: { request: Request }) => Promise<Response> } }
    }
  }
  const request = new Request(`${SITE}/api/example`, {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', origin: SITE },
    method: 'POST',
  })
  try {
    return await options.server.handlers.POST({ request })
  } catch (error) {
    if (error instanceof Response) return error
    throw error
  }
}

/** Every `callbackUrl` the page hands to its form and its links. */
function returnAddresses(node: ReactNode): string[] {
  if (Array.isArray(node)) return node.flatMap(returnAddresses)
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const { callbackUrl, children, search } = (
    node as ReactElement<{
      callbackUrl?: string
      children?: ReactNode
      search?: { callbackUrl: string }
    }>
  ).props
  const found = [callbackUrl, search?.callbackUrl].filter((value) => value !== undefined)
  return [...found, ...returnAddresses(children)]
}

describe('routes that take a return address', () => {
  beforeEach(() => vi.clearAllMocks())

  it.each([
    ['social sign-in', socialSignIn, 'callbackUrl', { provider: 'google' }, auth.signInSocial],
    ['email verification', sendVerification, 'callbackUrl', {}, auth.sendVerificationEmail],
    ['password reset', passwordReset, 'redirectTo', {}, auth.requestPasswordReset],
    ['email change', changeEmail, 'callbackUrl', { newEmail: 'new@example.com' }, auth.changeEmail],
    ['account deletion', deleteAccount, 'callbackUrl', {}, auth.deleteUser],
  ] as const)('%s accepts only this site', async (_name, route, field, extra, send) => {
    const body = { email: 'user@example.com', ...extra }
    expect((await post(route, { ...body, [field]: 'https://other.example/' })).status).toBe(400)
    expect(send).not.toHaveBeenCalled()

    // What counts is the address that is passed on.
    for (const sent of ['https:', SITE].flatMap((start) => buildAddresses(start, 2))) {
      send.mockClear()
      const { ok, status } = await post(route, { ...body, [field]: sent })
      expect(ok || status === 400, sent).toBe(true)
      expect(send).toHaveBeenCalledTimes(ok ? 1 : 0)
      const strings: string[] = []
      JSON.stringify(send.mock.calls, (_key, value) => {
        if (typeof value === 'string' && value.includes('other.example')) strings.push(value)
        return value
      })
      expect(strings.length > 0, sent).toBe(ok)
      expect(strings.filter((address) => !staysOnSite(address, SITE))).toEqual([])
    }

    const address = `${SITE}/app/registry?q=desk`
    expect((await post(route, { ...body, [field]: address })).ok).toBe(true)
    expect(JSON.stringify(send.mock.calls)).toContain(address)
  })

  it('sign-up accepts only this site', async () => {
    const body = { email: 'user@example.com', name: 'User' }
    for (const callbackUrl of buildAddresses('', 2).filter((path) => !staysOnSite(path, SITE))) {
      expect((await post(signUpRequest, { ...body, callbackUrl })).status, callbackUrl).toBe(400)
    }
    expect(auth.signUp).not.toHaveBeenCalled()

    expect((await post(signUpRequest, { ...body, callbackUrl: '/app/settings' })).ok).toBe(true)
    expect(auth.signUp.mock.calls[0]?.[0]).toMatchObject({
      callbackUrl: `${SITE}/sign-in?callbackUrl=%2Fapp%2Fsettings`,
    })
  })

  it.each([
    ['sign-in', signIn],
    ['sign-up', signUp],
  ])('the %s page passes on only this site', async (_name, route) => {
    const { beforeLoad, component } = (
      route as unknown as {
        options: {
          beforeLoad: (input: { search: { callbackUrl: string } }) => Promise<void>
          component: ComponentType
        }
      }
    ).options
    const renderPage = component as () => ReactNode
    for (const [callbackUrl, expected] of [
      ...buildAddresses('', 2).map((path) => [path, safeAuthCallbackPath(path)] as const),
      ['https://other.example/', '/app'],
      ['/app/registry?q=desk', '/app/registry?q=desk'],
    ] as const) {
      page.search = { callbackUrl }
      // Someone already signed in is redirected at once.
      await expect(beforeLoad({ search: { callbackUrl } })).rejects.toEqual({ href: expected })
      // The form and the link to the other page both carry the address.
      expect(returnAddresses(renderPage())).toEqual([expected, expected])
    }
  })

  it('billing ignores any address in the request', async () => {
    const outside = 'https://other.example/'
    const body = { cancelUrl: outside, returnUrl: outside, successUrl: outside }
    await post(checkout, body)
    await post(portal, body)
    expect(billing.createCheckout.mock.calls[0]?.[0]).toMatchObject({
      cancelUrl: `${SITE}/app/settings/billing?billing=cancelled`,
      successUrl: `${SITE}/app/settings/billing?billing=success`,
    })
    expect(billing.createPortal).toHaveBeenCalledWith('user-1', `${SITE}/app/settings/billing`)
  })
})

it.each([
  ['sign-in', signIn],
  ['profile settings', profileSettings],
])('the %s page opens whatever the error in its address looks like', (_name, route) => {
  const { validateSearch } = (
    route as unknown as {
      options: { validateSearch: { parse: (search: unknown) => { error?: string } } }
    }
  ).options
  // The router turns `?error=1` and `?error=true` into these.
  for (const error of [1, true, null, {}]) {
    expect(validateSearch.parse({ error }).error).toBe('unknown')
  }
  expect(validateSearch.parse({ error: 'link_expired' }).error).toBe('link_expired')
  expect(validateSearch.parse({}).error).toBeUndefined()
})
