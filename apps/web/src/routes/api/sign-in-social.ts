import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { getAuth } from '../../lib/auth.server'
import { invalidInputResponse, readJsonBody } from '../../lib/auth-input'
import { enforceAuthRateLimit } from '../../lib/auth-rate-limit.server'
import { verificationCallbackUrl } from '../../lib/auth-redirect'
import { requireSameOrigin, requireSameOriginUrl } from '../../lib/request-security'

const inputSchema = z.object({
  callbackUrl: z.string().url(),
  provider: z.literal('google'),
})

export const Route = createFileRoute('/api/sign-in-social')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        requireSameOrigin(request)
        const limited = await enforceAuthRateLimit(request, '/api/sign-in-social')
        if (limited) return limited
        const parsed = inputSchema.safeParse(await readJsonBody(request))
        if (!parsed.success) return invalidInputResponse('a Google provider and callback URL')
        requireSameOriginUrl(parsed.data.callbackUrl, request)
        const { callbackUrl, provider } = parsed.data
        const next = new URL(callbackUrl)
        return getAuth().signInSocial(
          {
            callbackUrl,
            // A failed sign-in returns to the sign-in page, which explains it.
            errorCallbackUrl: verificationCallbackUrl(request.url, next.pathname + next.search),
            provider,
          },
          new Headers(request.headers),
        )
      },
    },
  },
})
