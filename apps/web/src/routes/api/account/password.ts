import { env as cloudflareEnv } from 'cloudflare:workers'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import type { WebEnv } from '../../../env'
import { getAuth } from '../../../lib/auth.server'
import { invalidInputResponse, readJsonBody } from '../../../lib/auth-input'
import { enforceAuthRateLimit } from '../../../lib/auth-rate-limit.server'
import { requireAuthenticatedMutation } from '../../../lib/protected-request.server'
import { limitPasswordConfirmation } from '../../../lib/rate-limits.server'
import { requireSameOrigin } from '../../../lib/request-security'

const inputSchema = z.object({
  currentPassword: z.string().min(8).max(128),
  newPassword: z.string().min(8).max(128),
})

export const Route = createFileRoute('/api/account/password')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        requireSameOrigin(request)
        const limited = await enforceAuthRateLimit(request, '/api/account/password')
        if (limited) return limited
        const auth = getAuth()
        const { headers, user } = await requireAuthenticatedMutation(request, auth)
        const parsed = inputSchema.safeParse(await readJsonBody(request))
        if (!parsed.success) return invalidInputResponse('current and new passwords')
        const env = cloudflareEnv as unknown as WebEnv
        return limitPasswordConfirmation(env, user.id, () =>
          auth.changePassword(parsed.data, headers),
        )
      },
    },
  },
})
