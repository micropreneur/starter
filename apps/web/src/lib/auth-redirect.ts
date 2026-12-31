const DEFAULT_AUTH_CALLBACK_PATH = '/app'
const MAX_AUTH_CALLBACK_LENGTH = 2048
// Never requested. It only gives root-relative addresses something to resolve against.
const PLACEHOLDER_ORIGIN = 'https://callback.invalid'

/**
 * A return address must be a path on this site. It may also be written in full, with exactly the
 * site's own origin in front. Returns the resolved address, or nothing if it is anything else.
 */
export function resolveSameSiteUrl(value: string, siteUrl: string): URL | undefined {
  const { origin } = new URL(siteUrl)
  const isPath = value.startsWith('/') && !value.startsWith('//')
  const isOnOrigin =
    value.startsWith(origin) &&
    /^(?:[/?#]|$)/.test(value.slice(origin.length)) &&
    !value.includes('\\')
  if (!isPath && !isOnOrigin) return undefined
  if (!URL.canParse(value, siteUrl)) return undefined
  const url = new URL(value, siteUrl)
  if (url.origin !== origin) return undefined
  // Only a plain path is accepted.
  if (!/^\/(?!\/|%(?:09|0a|0d|2f|5c))/i.test(url.pathname)) return undefined
  return url
}

/** Returns the resolved path, so the address that was checked is the address that is used. */
export function safeAuthCallbackPath(value: string | undefined): string {
  if (!value?.startsWith('/')) return DEFAULT_AUTH_CALLBACK_PATH
  const url = resolveSameSiteUrl(value, PLACEHOLDER_ORIGIN)
  const path = url && `${url.pathname}${url.search}${url.hash}`
  // The pages also send this path with the origin in front, so it must pass the check that way too.
  if (!path || !resolveSameSiteUrl(PLACEHOLDER_ORIGIN + path, PLACEHOLDER_ORIGIN)) {
    return DEFAULT_AUTH_CALLBACK_PATH
  }
  return path.length <= MAX_AUTH_CALLBACK_LENGTH ? path : DEFAULT_AUTH_CALLBACK_PATH
}

/** The sign-in page's address, which leads on to `callbackPath` after signing in. */
export function verificationCallbackUrl(requestUrl: string, callbackPath: string | undefined) {
  const callbackUrl = new URL('/sign-in', requestUrl)
  callbackUrl.searchParams.set('callbackUrl', safeAuthCallbackPath(callbackPath))
  return callbackUrl.toString()
}
