import { env as cloudflareEnv } from 'cloudflare:workers'
import { createFileRoute } from '@tanstack/react-router'

import type { WebEnv } from '../../env'
import { getAuth } from '../../lib/auth.server'
import { invalidInputResponse, parseSignUpRequest, readJsonBody } from '../../lib/auth-input'
import { enforceAuthRateLimit } from '../../lib/auth-rate-limit.server'
import { verificationCallbackUrl } from '../../lib/auth-redirect'
import { limitEmailRequest } from '../../lib/rate-limits.server'
import { requireSameOrigin } from '../../lib/request-security'
import { turnstileRejectedResponse, verifyTurnstileChallenge } from '../../lib/turnstile.server'

export const Route = createFileRoute('/api/sign-up')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        requireSameOrigin(request)
        const limited = await enforceAuthRateLimit(request, '/api/sign-up')
        if (limited) return limited
        const input = parseSignUpRequest(await readJsonBody(request))
        if (!input) {
          return invalidInputResponse('a valid name and email address')
        }

        const env = cloudflareEnv as unknown as WebEnv
        if (
          !(await verifyTurnstileChallenge({
            action: 'sign_up',
            env,
            request,
            token: input.turnstileToken,
          }))
        ) {
          return turnstileRejectedResponse()
        }
        const refusal = await limitEmailRequest(env, request, 'verify', input.account.email)
        if (refusal) return refusal

        const response = await getAuth().signUp(
          {
            ...input.account,
            callbackUrl: verificationCallbackUrl(request.url, input.callbackUrl),
          },
          new Headers(request.headers),
        )
        if (!response.ok) return response

        // One fixed answer for every address. Only the provider's cookies are passed on.
        const headers = new Headers()
        for (const cookie of response.headers.getSetCookie()) headers.append('set-cookie', cookie)
        return Response.json({ status: true }, { headers })
      },
    },
  },
})
