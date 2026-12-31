import { env as cloudflareEnv } from 'cloudflare:workers'
import { createFileRoute } from '@tanstack/react-router'

import type { WebEnv } from '../../env'
import { getAuth } from '../../lib/auth.server'
import { invalidInputResponse, parseSignInInput, readJsonBody } from '../../lib/auth-input'
import { enforceAuthRateLimit } from '../../lib/auth-rate-limit.server'
import { limitSignIn } from '../../lib/rate-limits.server'
import { requireSameOrigin } from '../../lib/request-security'

export const Route = createFileRoute('/api/sign-in')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        requireSameOrigin(request)
        const limited = await enforceAuthRateLimit(request, '/api/sign-in')
        if (limited) return limited
        const input = parseSignInInput(await readJsonBody(request))
        if (!input) return invalidInputResponse('non-empty "email" and "password" strings')
        const env = cloudflareEnv as unknown as WebEnv
        return limitSignIn(env, request, input.email, () =>
          getAuth().signIn(input, new Headers(request.headers)),
        )
      },
    },
  },
})
