import { describe, expect, it, vi } from 'vitest'

const provider = vi.hoisted(() => ({
  handleRequest: vi.fn(async (_request: Request) => Response.json({})),
}))
vi.mock('./auth.server', () => ({ getAuth: () => provider }))
vi.mock('./auth-redirect', async (importOriginal) => {
  const original = await importOriginal<typeof import('./auth-redirect')>()
  return { ...original, resolveSameSiteUrl: vi.fn(original.resolveSameSiteUrl) }
})

import { Route } from '../routes/api/auth/$'
import { handlePublicAuthRequest } from './auth-ingress.server'
import { resolveSameSiteUrl } from './auth-redirect'
import { buildAddresses, staysOnSite } from './return-address-cases'

const site = 'https://starter.example'
const endpoint = `${site}/api/auth/callback/google`
const outside = 'https://other.example/'
const createAuth = () => ({ handleRequest: vi.fn(async (_request: Request) => Response.json({})) })
const send = (field: string, address: string) =>
  new Request(`${endpoint}?${new URLSearchParams({ [field]: address })}`)

describe('requests to the auth endpoints', () => {
  it.each([
    'callback/google',
    'delete-user/callback',
    'error',
    'reset-password/made-up-token',
    'verify-email',
  ])('reach %s, which the app or its emails use', async (path) => {
    const auth = createAuth()
    const request = new Request(`${site}/api/auth/${path}?token=made-up&callbackURL=%2Fapp`)
    expect((await handlePublicAuthRequest(request, auth)).status).toBe(200)
    expect(auth.handleRequest).toHaveBeenCalledExactlyOnceWith(request)

    const post = new Request(request.url, { method: 'POST' })
    expect((await handlePublicAuthRequest(post, auth)).status).toBe(404)
    expect(auth.handleRequest).toHaveBeenCalledOnce()
  })

  it.each([
    'account-info',
    'change-email',
    'change-password',
    'delete-user',
    'get-access-token',
    'get-session',
    'link-social',
    'list-accounts',
    'list-sessions',
    'ok',
    'request-password-reset',
    'reset-password',
    'send-verification-email',
    'sign-in/email',
    'sign-in/social',
    'sign-out',
    'sign-up/email',
    'unlink-account',
    'update-user',
    'verify-password',
    '/sign-in/email',
    'sign-in%2Femail',
    'sign-in/email/',
    'sign-in/email%20',
    'verify-email/../sign-in/email',
    'an-endpoint-added-later',
  ])('are closed for %s', async (path) => {
    for (const method of ['GET', 'POST']) {
      const auth = createAuth()
      const request = new Request(`${site}/api/auth/${path}`, { method })
      expect((await handlePublicAuthRequest(request, auth)).status).toBe(404)
      expect(auth.handleRequest).not.toHaveBeenCalled()
    }
  })

  it.each(['callbackURL', 'errorCallbackURL', 'newUserCallbackURL', 'redirectTo'])(
    'are refused when %s is outside this site',
    async (field) => {
      const refusing = createAuth()
      expect((await handlePublicAuthRequest(send(field, outside), refusing)).status).toBe(400)
      expect(refusing.handleRequest).not.toHaveBeenCalled()

      for (const address of ['/app/settings', `${site}/sign-in?callbackUrl=%2Fapp`]) {
        const auth = createAuth()
        expect((await handlePublicAuthRequest(send(field, address), auth)).status).toBe(200)
        expect(auth.handleRequest).toHaveBeenCalledOnce()
      }
    },
  )

  it('are refused whenever the shared check refuses the text that was sent', async () => {
    vi.mocked(resolveSameSiteUrl).mockReturnValueOnce(undefined)
    const request = send('callbackURL', '/app/settings')
    expect((await handlePublicAuthRequest(request, createAuth())).status).toBe(400)
    expect(resolveSameSiteUrl).toHaveBeenLastCalledWith('/app/settings', request.url)
  })

  it('reach the provider only with an address that stays on this site', async () => {
    const accepted: string[] = []
    for (const address of ['', 'https:', site].flatMap((start) => buildAddresses(start, 2))) {
      const response = await handlePublicAuthRequest(send('callbackURL', address), createAuth())
      if (response.status === 200) accepted.push(address)
    }
    expect(accepted.length).toBeGreaterThan(0)
    expect(accepted.filter((address) => !staysOnSite(address, site))).toEqual([])
  })

  it('are refused when any copy of a repeated return address is outside this site', async () => {
    const fields = `callbackURL=%2Fapp&callbackURL=${encodeURIComponent(outside)}`
    const request = new Request(`${endpoint}?${fields}`)
    expect((await handlePublicAuthRequest(request, createAuth())).status).toBe(400)
  })

  it('go through this check on the route', async () => {
    const { handlers } = (
      Route.options as unknown as {
        server: {
          handlers: Record<string, (input: { request: Request }) => Promise<Response>>
        }
      }
    ).server
    const post = new Request(endpoint, { method: 'POST' })
    expect((await handlers.POST?.({ request: post }))?.status).toBe(404)
    const refused = send('callbackURL', outside)
    expect((await handlers.GET?.({ request: refused }))?.status).toBe(400)
    expect(provider.handleRequest).not.toHaveBeenCalled()

    const ordinary = send('callbackURL', '/app')
    expect((await handlers.GET?.({ request: ordinary }))?.status).toBe(200)
    expect(provider.handleRequest).toHaveBeenCalledExactlyOnceWith(ordinary)
  })
})
