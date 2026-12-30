import { describe, expect, it } from 'vitest'

import { resolveSameSiteUrl, safeAuthCallbackPath, verificationCallbackUrl } from './auth-redirect'
import { buildAddresses, staysOnSite } from './return-address-cases'

const site = 'https://starter.example'

describe('auth redirect continuity', () => {
  it('accepts only root-relative callback paths', () => {
    expect(safeAuthCallbackPath('/invitations/winv_example?accept=1')).toBe(
      '/invitations/winv_example?accept=1',
    )
    expect(safeAuthCallbackPath(undefined)).toBe('/app')
    expect(safeAuthCallbackPath('https://other.example')).toBe('/app')
    expect(safeAuthCallbackPath('//other.example')).toBe('/app')
    expect(safeAuthCallbackPath('invitations/winv_example')).toBe('/app')
  })

  it('returns only paths that stay on this site', () => {
    const results = buildAddresses('', 4).map((address) => safeAuthCallbackPath(address))
    expect(results.filter((path) => !staysOnSite(path, site))).toEqual([])
    expect(results.some((path) => path !== '/app')).toBe(true)
  })

  it.each(['http://starter.example', 'https://starter.example', 'http://localhost:3000'])(
    'accepts only plainly written addresses on %s',
    (origin) => {
      const starts = ['', origin, `${new URL(origin).protocol}`, `${new URL(origin).protocol}//`]
      const accepted = starts
        .flatMap((start) => buildAddresses(start, 3))
        .filter((address) => resolveSameSiteUrl(address, `${origin}/api/example`))
      expect(accepted.filter((address) => !staysOnSite(address, origin))).toEqual([])
      expect(accepted.some((address) => address.startsWith(origin))).toBe(true)
      expect(accepted.some((address) => address.startsWith('/'))).toBe(true)

      for (const rest of ['', '/', '?a=b', '#top', '/app/two%20words?a=b#top']) {
        expect(resolveSameSiteUrl(origin + rest, `${origin}/api/example`)?.origin).toBe(origin)
      }
    },
  )

  it.each([
    '',
    '//[',
    '/\\[',
    'app',
    'javascript:alert(1)',
    '//starter.example/app',
    'https://starter.example:443/app',
    'https://starter.example@starter.example/app',
    'https://callback.invalid/app/settings',
  ])('refuses %j', (value) => {
    expect(resolveSameSiteUrl(value, site)).toBeUndefined()
    expect(safeAuthCallbackPath(value)).toBe('/app')
  })

  it.each([
    '/',
    '/app/settings/billing?billing=success#billing',
    '/app/registry?q=two%20words&page=1',
    '/app?next=https://other.example/',
    '/app/a%2Fb',
  ])('keeps the ordinary address %s', (value) => {
    expect(safeAuthCallbackPath(value)).toBe(value)
  })

  it('returns only paths that are also accepted with the origin in front', () => {
    const values = ['/app?a=', '/app#', '/app/'].flatMap((start) => buildAddresses(start, 2))
    const paths = values.map((value) => safeAuthCallbackPath(value))
    expect(paths.filter((path) => !resolveSameSiteUrl(site + path, site))).toEqual([])
    expect(paths.some((path) => path.startsWith('/app?a='))).toBe(true)
  })

  it('returns the resolved address, not the text that was sent', () => {
    expect(safeAuthCallbackPath('/app/registry/../settings')).toBe('/app/settings')
  })

  it('limits the length of the address it returns', () => {
    const longest = `/${'a'.repeat(2047)}`
    expect(safeAuthCallbackPath(longest)).toBe(longest)
    expect(safeAuthCallbackPath(`${longest}a`)).toBe('/app')
    expect(safeAuthCallbackPath(`/${'é'.repeat(1000)}`)).toBe('/app')
  })

  it('returns verification to sign-in while preserving the intended page', () => {
    expect(
      verificationCallbackUrl(
        'https://starter.example/api/sign-up',
        '/invitations/winv_example?accept=1',
      ),
    ).toBe('https://starter.example/sign-in?callbackUrl=%2Finvitations%2Fwinv_example%3Faccept%3D1')
    expect(
      verificationCallbackUrl('https://starter.example/api/sign-up', 'https://other.example/'),
    ).toBe('https://starter.example/sign-in?callbackUrl=%2Fapp')
  })
})
