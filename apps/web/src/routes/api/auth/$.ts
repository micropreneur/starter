import { createFileRoute } from '@tanstack/react-router'

import { getAuth } from '../../../lib/auth.server'
import { handlePublicAuthRequest } from '../../../lib/auth-ingress.server'

export const Route = createFileRoute('/api/auth/$')({
  server: {
    handlers: {
      GET: ({ request }) => handlePublicAuthRequest(request, getAuth()),
      // Refused as well. Without this, the router would answer with a page.
      POST: ({ request }) => handlePublicAuthRequest(request, getAuth()),
    },
  },
})
