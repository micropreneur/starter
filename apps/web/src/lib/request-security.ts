import { resolveSameSiteUrl } from './auth-redirect'

export function requireSameOrigin(request: Request) {
  const origin = request.headers.get('origin')
  if (!origin || origin !== new URL(request.url).origin) {
    throw new Response('Invalid request origin.', { status: 403 })
  }
}

export function requireSameOriginUrl(value: string, request: Request) {
  // Callers need an absolute URL, so a relative address is refused as well.
  if (!URL.canParse(value) || !resolveSameSiteUrl(value, request.url)) {
    throw new Response('Invalid callback URL.', { status: 400 })
  }
}
