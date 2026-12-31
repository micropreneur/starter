import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// `rate-limits.server.test.ts` covers a Worker without the binding.
const worker = vi.hoisted(() => ({ env: {} as Record<string, unknown> }))
vi.mock('cloudflare:workers', () => ({ env: worker.env, waitUntil: vi.fn() }))

import { enforceAuthRateLimit } from './auth-rate-limit.server'
import { changes } from './changing-routes.testing'

const SITE = 'https://starter.example.com'
const limited = [
  '/api/account/delete',
  '/api/account/email',
  '/api/account/password',
  '/api/request-password-reset',
  '/api/reset-password',
  '/api/send-verification',
  '/api/sign-in',
  '/api/sign-in-social',
  '/api/sign-up',
]

/** They take no password, create no account and send no email. Uploads have a limit per person. */
const reviewed = [
  '/api/account/profile',
  '/api/auth/$',
  '/api/billing/checkout',
  '/api/billing/portal',
  '/api/billing/webhook',
  '/api/files/avatar',
  '/api/files/complete',
  '/api/files/logo',
  '/api/files/upload-url',
  '/api/sign-out',
]

const limit = vi.fn()

beforeEach(() => {
  limit.mockReset().mockResolvedValue({ success: false })
  worker.env.AUTH_RATE_LIMITER = { limit }
})

const request = (path: string, address = '203.0.113.7') =>
  new Request(`${SITE}${path}`, {
    body: '{}',
    headers: { 'CF-Connecting-IP': address, origin: SITE },
    method: 'POST',
  })

describe('the limit per network', () => {
  it('is decided for every route that changes something', () => {
    expect([...changes.keys()].sort()).toEqual([...limited, ...reviewed].sort())
  })

  it.each(limited)('counts %s under its own fixed name', async (route) => {
    const paths = [route, `${route}?again=1`, '/api/example', '/']
    for (const path of paths) {
      const answer = await changes.get(route)?.POST?.({ request: request(path) })
      expect(answer?.status).toBe(429)
    }
    expect(limit.mock.calls).toEqual(
      paths.map(() => [{ key: `starter.example.com:${route}:203.0.113.7` }]),
    )
  })

  it('lets a request through until the limit is reached', async () => {
    limit.mockResolvedValue({ success: true })
    expect(await enforceAuthRateLimit(request('/api/sign-in'), '/api/sign-in')).toBeUndefined()
  })

  it('does not count a request from another site', async () => {
    const foreign = new Request(`${SITE}/api/sign-in`, {
      headers: { origin: 'https://other.example' },
      method: 'POST',
    })
    await expect(changes.get('/api/sign-in')?.POST?.({ request: foreign })).rejects.toBeInstanceOf(
      Response,
    )
    expect(limit).not.toHaveBeenCalled()
  })

  it('answers with a typed 429 response and when to try again', async () => {
    const response = await enforceAuthRateLimit(request('/api/sign-up'), '/api/sign-up')
    expect(response?.status).toBe(429)
    expect(response?.headers.get('Retry-After')).toBe('60')
    await expect(response?.json()).resolves.toEqual({
      error: 'rate_limited',
      message: 'Too many tries. Try again in 60 seconds.',
    })
  })

  it('counts one IPv6 network as one sender', async () => {
    for (const address of ['2001:db8:0:1::1', '2001:0db8:0:1:ffff::2', '2001:db8:0:2::1']) {
      await enforceAuthRateLimit(request('/api/sign-in', address), '/api/sign-in')
    }
    const keys = limit.mock.calls.map(([{ key }]) => key)
    expect(keys[0]).toBe('starter.example.com:/api/sign-in:2001:db8:0:1::/64')
    expect(keys[1]).toBe(keys[0])
    expect(keys[2]).not.toBe(keys[0])
  })
})

describe('wrangler.jsonc', () => {
  it('declares the limiter, so every deployment has it', () => {
    const file = new URL('../../wrangler.jsonc', import.meta.url)
    const { config } = ts.parseConfigFileTextToJson('wrangler.jsonc', readFileSync(file, 'utf8'))
    expect(config.ratelimits).toContainEqual({
      name: 'AUTH_RATE_LIMITER',
      namespace_id: expect.stringMatching(/^\d+$/),
      simple: { limit: 10, period: 60 },
    })
  })
})
