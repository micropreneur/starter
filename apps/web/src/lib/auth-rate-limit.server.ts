import { env as cloudflareEnv } from 'cloudflare:workers'

import type { WebEnv } from '../env'
import { limitRequests, senderAddress, tooManyTriesResponse } from './rate-limits.server'

let warned = false

/**
 * The first, cheap limit: tries per route and network. Every route that takes a password, creates
 * an account, or sends an email calls it with its own fixed name, which is what the tries are
 * counted under.
 */
export async function enforceAuthRateLimit(
  request: Request,
  route: `/api/${string}`,
): Promise<Response | undefined> {
  const env = cloudflareEnv as unknown as WebEnv
  const key = `${new URL(request.url).hostname}:${route}:${senderAddress(request)}`
  if (!env.AUTH_RATE_LIMITER) {
    if (!warned) {
      console.error(
        'AUTH_RATE_LIMITER is missing. Add the "ratelimits" entry to wrangler.jsonc and deploy again. Until then tries are counted in D1.',
      )
      warned = true
    }
    return limitRequests(env, key)
  }

  const { success } = await env.AUTH_RATE_LIMITER.limit({ key })
  return success ? undefined : tooManyTriesResponse(60)
}
