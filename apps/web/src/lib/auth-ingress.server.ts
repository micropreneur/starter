import type { AuthPort } from '@micropreneur/auth'

import { resolveSameSiteUrl } from './auth-redirect'

/**
 * The provider's own endpoints that the app uses, spelled as the app and its emails spell them: the
 * return from Google, the page for a return that cannot be matched, and the links in emails. The
 * rest is closed, because the app has its own routes, with the same-site check, the challenge, and
 * the limits on tries.
 */
const openEndpoints =
  /^\/api\/auth\/(callback\/[^/]+|delete-user\/callback|error|reset-password\/[^/]+|verify-email)$/

// The fields that can hold a return address.
const returnAddressFields = ['callbackURL', 'errorCallbackURL', 'newUserCallbackURL', 'redirectTo']

function hasUnsafeReturnAddress(request: Request) {
  const { searchParams } = new URL(request.url)
  return returnAddressFields
    .flatMap((name) => searchParams.getAll(name))
    .some((value) => !resolveSameSiteUrl(value, request.url))
}

/** Opens only the endpoints above, and holds them to the same return address check as the app's own routes. */
export async function handlePublicAuthRequest(
  request: Request,
  auth: Pick<AuthPort, 'handleRequest'>,
) {
  if (request.method !== 'GET' || !openEndpoints.test(new URL(request.url).pathname)) {
    return new Response('Not found.', { status: 404 })
  }
  if (hasUnsafeReturnAddress(request)) {
    return Response.json({ error: 'The return address must be on this site.' }, { status: 400 })
  }
  return auth.handleRequest(request)
}
