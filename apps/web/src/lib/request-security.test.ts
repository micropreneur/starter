import { describe, expect, it } from 'vitest'

import { requireSameOrigin, requireSameOriginUrl } from './request-security'
import { buildAddresses, staysOnSite } from './return-address-cases'

describe('request security', () => {
  it('accepts same-origin mutation requests and callbacks', () => {
    const request = new Request('https://starter.example/api/sign-in-social', {
      headers: { origin: 'https://starter.example' },
    })
    expect(() => requireSameOrigin(request)).not.toThrow()
    expect(() =>
      requireSameOriginUrl('https://starter.example/invitations/token', request),
    ).not.toThrow()
  })

  it('rejects missing or cross-origin request origins', () => {
    expect(() =>
      requireSameOrigin(new Request('https://starter.example/api/sign-in-social')),
    ).toThrow(Response)
    expect(() =>
      requireSameOrigin(
        new Request('https://starter.example/api/sign-in-social', {
          headers: { origin: 'https://attacker.example' },
        }),
      ),
    ).toThrow(Response)
  })

  it.each([
    'not-a-url',
    '/app',
    'https://attacker.example/app',
    'https://starter.example.attacker.example/',
    'https://starter.example@attacker.example/',
  ])('rejects invalid callback %s', (callback) => {
    const request = new Request('https://starter.example/api/sign-in-social')
    expect(() => requireSameOriginUrl(callback, request)).toThrow(Response)
  })

  it.each(['http', 'https'])('accepts only callbacks on this site on an %s site', (scheme) => {
    const site = `${scheme}://starter.example`
    const request = new Request(`${site}/api/sign-in-social`)
    const accepted = ['', `${scheme}:`, `${scheme}://`, site]
      .flatMap((start) => buildAddresses(start, 2))
      .filter((address) => {
        try {
          requireSameOriginUrl(address, request)
          return true
        } catch {
          return false
        }
      })
    expect(accepted.length).toBeGreaterThan(0)
    expect(
      accepted.filter((address) => !address.startsWith(site) || !staysOnSite(address, site)),
    ).toEqual([])
    expect(() => requireSameOriginUrl(`${site}/app?q=a%20b#top`, request)).not.toThrow()
  })
})
