import { describe, expect, it, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {}, waitUntil: vi.fn() }))
// The check comes before anything that needs an account.
vi.mock('./auth.server', () => ({ getAuth: () => ({}) }))

import { changes } from './changing-routes.testing'

const SITE = 'https://app.example'

// Stripe signs its requests instead, and the provider's own endpoints accept only GET.
const reviewed = ['/api/auth/$', '/api/billing/webhook']

const handlers = [...changes].flatMap(([route, methods]) =>
  reviewed.includes(route)
    ? []
    : Object.entries(methods).map(([method, handler]) => [method, route, handler] as const),
)

describe('routes that change something', () => {
  it('are all found', () => {
    expect(handlers.length).toBeGreaterThanOrEqual(17)
  })

  it.each(handlers)(
    '%s %s refuses a request from another site',
    async (method, _route, handler) => {
      for (const origin of ['https://other.example', 'null', undefined]) {
        const request = new Request(`${SITE}/api/example`, {
          body: '{}',
          headers: { 'content-type': 'text/plain', ...(origin ? { origin } : {}) },
          method: method === 'ANY' ? 'POST' : method,
        })
        const answer = await (async () => handler({ request }))().catch((error: unknown) => error)
        expect(answer).toBeInstanceOf(Response)
        expect((answer as Response).status).toBe(403)
      }
    },
  )
})
