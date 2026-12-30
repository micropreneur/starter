import { createFileRoute } from '@tanstack/react-router'

import { getAuth } from '../../lib/auth.server'
import { requireSameOrigin } from '../../lib/request-security'

export const Route = createFileRoute('/api/sign-out')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        requireSameOrigin(request)
        return getAuth().signOut(new Headers(request.headers))
      },
    },
  },
})
