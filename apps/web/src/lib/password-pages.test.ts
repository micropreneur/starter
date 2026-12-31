import { type ComponentType, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({
  account: null as { confirmed: boolean; email: string } | null,
  formAddress: undefined as string | undefined,
  search: {} as { callbackUrl?: string; token?: string },
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useLoaderData: () => ({ account: page.account }),
    useSearch: () => page.search,
  }),
  // Written the way the router would, so tests can read the address back.
  Link: ({ search, to }: { search: { callbackUrl?: string }; to: string }) =>
    createElement('a', { href: `${to}?${new URLSearchParams(search)}` }),
  useHydrated: () => true,
}))
vi.mock('../components/auth-page-shell', () => ({
  AuthPageShell: ({ children, title }: { children: React.ReactNode; title: string }) =>
    createElement('main', null, createElement('h1', null, title), children),
}))
vi.mock('../components/auth-forms', () => ({
  PasswordResetRequestForm: ({ callbackUrl }: { callbackUrl?: string }) => {
    page.formAddress = callbackUrl
    return null
  },
}))
const lookUp = vi.hoisted(() => vi.fn(async () => null))
vi.mock('cloudflare:workers', () => ({ env: {} }))
// Runs server functions directly.
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const builder = {
      handler: (run: (input: { data?: unknown }) => unknown) => run,
      validator: () => builder,
    }
    return builder
  },
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))
vi.mock('./auth.server', () => ({ getAuth: () => ({ getPasswordLinkAccount: lookUp }) }))

import { Route as forgotPassword } from '../routes/forgot-password'
import { Route as passwordPage } from '../routes/reset-password'
import { safeAuthCallbackPath } from './auth-redirect'
import { buildAddresses } from './return-address-cases'

function render(route: unknown) {
  const { component } = (route as { options: { component: ComponentType } }).options
  return renderToStaticMarkup(createElement(component))
}

function links(html: string) {
  return [...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href?.replaceAll('&amp;', '&'))
}

const returnTo = '/sign-in?callbackUrl=%2Fapp%2Fregistry%3Fq%3Ddesk'
const addresses = [
  [returnTo, returnTo],
  ['https://other.example/', '/app'],
  ...buildAddresses('', 2).map((path) => [path, safeAuthCallbackPath(path)] as const),
] as const

describe('the page an emailed link opens', () => {
  beforeEach(() => {
    page.account = null
    page.search = {}
  })

  it('offers sign-in and another link when the link no longer works', () => {
    expect(links(render(passwordPage))).toEqual([
      '/sign-in',
      '/forgot-password?callbackUrl=undefined',
    ])
    for (const [callbackUrl, expected] of addresses) {
      page.search = { callbackUrl }
      expect(links(render(passwordPage)), callbackUrl).toEqual([
        expected,
        `/forgot-password?${new URLSearchParams({ callbackUrl: expected })}`,
      ])
    }
  })

  it('treats a token that is too long as a link that no longer works', async () => {
    const { loader } = passwordPage.options as unknown as {
      loader: (input: { deps: { token?: string } }) => Promise<unknown>
    }
    expect(await loader({ deps: { token: 'x'.repeat(100_000) } })).toEqual({ account: null })
    expect(lookUp).not.toHaveBeenCalled()
    await loader({ deps: { token: 'made-up' } })
    expect(lookUp).toHaveBeenCalledWith('made-up')
  })

  it('names the account for password managers', () => {
    page.search = { token: 'made-up' }
    page.account = { confirmed: false, email: 'owner@example.com' }
    const confirming = render(passwordPage)
    expect(confirming).toContain('Choose your password')
    const field = confirming.match(/<input[^>]*autoComplete="username"[^>]*>/i)?.[0]
    expect(field).toContain('value="owner@example.com"')
    expect(field).toMatch(/readonly/i)
    expect(confirming).toMatch(/autoComplete="new-password"/i)
    expect(confirming).toContain('Use at least eight characters.')

    page.account = { confirmed: true, email: 'owner@example.com' }
    expect(render(passwordPage)).toContain('Choose a new password')
  })
})

it('asking for another link keeps the return address, on this site only', () => {
  page.search = {}
  expect(links(render(forgotPassword))).toEqual(['/sign-in'])
  expect(page.formAddress).toBeUndefined()
  for (const [callbackUrl, expected] of addresses) {
    page.search = { callbackUrl }
    expect(links(render(forgotPassword)), callbackUrl).toEqual([expected])
    expect(page.formAddress, callbackUrl).toBe(expected)
  }
})
