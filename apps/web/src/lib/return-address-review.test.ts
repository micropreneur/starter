import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fileURLToPath(new URL('../', import.meta.url))

/**
 * Files that name a return address or send someone to an address that is not fixed text.
 * Before adding one, check that an address from a request goes through `safeAuthCallbackPath` or
 * `requireSameOriginUrl`, or that the file builds the address itself.
 */
const reviewed = [
  // Check the address.
  'lib/auth-ingress.server.ts',
  'lib/auth-input.ts',
  'lib/auth-redirect.ts',
  'routes/api/account/delete.ts',
  'routes/api/account/email.ts',
  'routes/api/request-password-reset.ts',
  'routes/api/send-verification.ts',
  'routes/api/sign-in-social.ts',
  'routes/api/sign-up.ts',
  'routes/app.tsx',
  'routes/forgot-password.tsx',
  'routes/onboarding.tsx',
  'routes/reset-password.tsx',
  'routes/sign-in.tsx',
  'routes/sign-up.tsx',
  // Receives an address the sign-in and sign-up pages have already checked.
  'components/auth-forms.tsx',
  // Sends fixed addresses to the routes in tests.
  'lib/rate-limits.testing.ts',
  // Build the address themselves, or receive it from billing.
  'components/account-settings/billing-settings.tsx',
  'components/account-settings/danger-zone-settings.tsx',
  'components/account-settings/profile-settings.tsx',
  'routes/api/billing/checkout.ts',
]

const signs = [
  // Common names for a return address.
  /(callback|redirect|return|success|cancel|continue|next)_?-?(url|uri|to|path)\b/i,
  // A router redirect or navigation to an address, rather than to a typed route.
  /\b(redirect|navigate)\(\s*\{[^}]*\bhref\b/,
  /\b(redirect|navigate)\(\s*\{[^}]*\bto\b(?!\s*:\s*['"])/,
  /\bhistory\.(push|replace)\(\s*(?!'[^']*'\s*\))/,
  // A link to an address taken from the page address.
  /\bhref=\{[^}]*\b(search|params|query)\b/i,
  /\bResponse\.redirect\(/,
  // A Location header.
  /\blocation['"]?\s*[:,]\s*(?!\{)[\w`'"]/i,
  /\bheaders\s*:\s*\{[^}]*\blocation\s*[,}]/i,
  // A browser navigation to anything but fixed text.
  /\blocation\.(assign|replace)\(\s*(?!'[^']*'\s*\))/,
  /\blocation(\.href)?\s*=(?!=)/,
  /\bwindow\.open\(/,
  // A request handed straight to the sign-in provider.
  /\.handleRequest\(/,
]

function handlesReturnAddress(code: string) {
  return signs.some((sign) => sign.test(code))
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.[jt]sx?$/.test(entry.name) && !/\.(test|gen)\.[jt]sx?$/.test(entry.name) ? [path] : []
  })
}

describe('files that handle a return address', () => {
  it('are all on the reviewed list', () => {
    const found = sourceFiles(source)
      .filter((path) => handlesReturnAddress(readFileSync(path, 'utf8')))
      .map((path) => relative(source, path).replaceAll('\\', '/'))
    expect(found.sort()).toEqual([...reviewed].sort())
  })

  it.each([
    'validateSearch: z.object({ callbackUrl: z.string() })',
    "url.searchParams.get('callbackURL')",
    'const { redirectTo } = body',
    'search.return_to',
    'throw redirect({ href: search.next })',
    'throw redirect({ replace: true, href })',
    'navigate({ to: search.back })',
    'throw redirect({ replace: true, to })',
    'router.history.push(search.back)',
    '<a href={search.back}>',
    'new Response(null, { headers: { location }, status: 302 })',
    'return Response.redirect(target)',
    'new Response(null, { headers: { Location: target }, status: 302 })',
    "headers.set('location', target)",
    'window.location.assign(target)',
    "location.replace('/' + target)",
    'window.location.href = target',
    'window.location = target',
    'window.open(target)',
    'getAuth().handleRequest(request)',
  ])('are recognized by %s', (code) => {
    expect(handlesReturnAddress(code)).toBe(true)
  })

  it.each([
    "throw redirect({ to: '/app' })",
    "navigate({ search: { page: 1 }, to: '/app' })",
    "router.history.push('/app')",
    '<a href={siteLinks.docs}>',
    "window.location.assign('/app')",
    'state.location.pathname',
  ])('do not include %s', (code) => {
    expect(handlesReturnAddress(code)).toBe(false)
  })
})
