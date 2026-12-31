import { describe, expect, it, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {}, waitUntil: vi.fn() }))

import { responseError } from '../components/account-settings/shared'
import { readError } from '../components/auth-forms'
import { tooManyTriesResponse } from './rate-limits.server'

describe.each([
  ['sign-in, sign-up and reset forms', readError],
  ['settings forms', responseError],
])('the %s', (_name, read) => {
  it('say when to try again', async () => {
    for (const [seconds, words] of [
      [1, '1 second'],
      [90, '90 seconds'],
      [91, '2 minutes'],
      [3600, '60 minutes'],
    ] as const) {
      expect(await read(tooManyTriesResponse(seconds))).toBe(
        `Too many tries. Try again in ${words}.`,
      )
    }
  })

  it('still explain other refusals', async () => {
    const refusal = Response.json({ error: 'Complete the challenge.' }, { status: 400 })
    expect(await read(refusal)).toBe('Complete the challenge.')
  })
})
