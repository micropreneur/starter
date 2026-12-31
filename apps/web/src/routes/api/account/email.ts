import { env as cloudflareEnv } from 'cloudflare:workers'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import type { WebEnv } from '../../../env'
import { getAuth } from '../../../lib/auth.server'
import { invalidInputResponse, readJsonBody } from '../../../lib/auth-input'
import { enforceAuthRateLimit } from '../../../lib/auth-rate-limit.server'
import { requireAuthenticatedMutation } from '../../../lib/protected-request.server'
import { limitAddressChange } from '../../../lib/rate-limits.server'
import { requireSameOrigin, requireSameOriginUrl } from '../../../lib/request-security'

const inputSchema = z.object({
  callbackUrl: z.string().url(),
  newEmail: z.email().transform((email) => email.toLowerCase()),
})

export const Route = createFileRoute('/api/account/email')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        requireSameOrigin(request)
        const limited = await enforceAuthRateLimit(request, '/api/account/email')
        if (limited) return limited
        const auth = getAuth()
        const { headers, user } = await requireAuthenticatedMutation(request, auth)
        const parsed = inputSchema.safeParse(await readJsonBody(request))
        if (!parsed.success) return invalidInputResponse('a new email and callback URL')
        requireSameOriginUrl(parsed.data.callbackUrl, request)
        if (parsed.data.newEmail === user.email.toLowerCase()) {
          return Response.json({ error: 'Enter a different email address.' }, { status: 400 })
        }
        const env = cloudflareEnv as unknown as WebEnv
        const refusal = await limitAddressChange(env, request, user.id, parsed.data.newEmail)
        if (refusal) return refusal
        return auth.changeEmail(parsed.data, headers)
      },
    },
  },
})
