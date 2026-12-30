import { env as cloudflareEnv } from 'cloudflare:workers'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import type { WebEnv } from '../../env'
import { getAuth } from '../../lib/auth.server'
import { invalidInputResponse, readJsonBody } from '../../lib/auth-input'
import { enforceAuthRateLimit } from '../../lib/auth-rate-limit.server'
import { limitEmailRequest } from '../../lib/rate-limits.server'
import { requireSameOrigin, requireSameOriginUrl } from '../../lib/request-security'

const inputSchema = z.object({ callbackUrl: z.string().url(), email: z.email() })

export const Route = createFileRoute('/api/send-verification')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        requireSameOrigin(request)
        const limited = await enforceAuthRateLimit(request, '/api/send-verification')
        if (limited) return limited
        const parsed = inputSchema.safeParse(await readJsonBody(request))
        if (!parsed.success) return invalidInputResponse('a valid email and callback URL')
        requireSameOriginUrl(parsed.data.callbackUrl, request)
        const env = cloudflareEnv as unknown as WebEnv
        const refusal = await limitEmailRequest(env, request, 'verify', parsed.data.email)
        if (refusal) return refusal
        try {
          await getAuth().sendVerificationEmail(
            parsed.data.email,
            parsed.data.callbackUrl,
            new Headers(request.headers),
          )
        } catch (error) {
          console.error('Email verification request failed.', error)
        }
        return Response.json(
          { message: 'If the address can be verified, a fresh link has been sent.' },
          { status: 202 },
        )
      },
    },
  },
})
