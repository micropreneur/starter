import type { WebEnv } from '../env'

type AdapterState = 'configured' | 'unconfigured'
type StripeMode = 'live' | 'test' | 'unconfigured' | 'unknown'

export async function handleReadinessRequest(
  request: Request,
  env: WebEnv,
): Promise<Response | undefined> {
  const url = new URL(request.url)
  if (url.pathname !== '/api/readiness') return undefined
  if (request.method !== 'GET') {
    return new Response('Method not allowed.', { headers: { Allow: 'GET' }, status: 405 })
  }

  let migrationsApplied = 0
  let databaseConnected = false
  try {
    const row = await env.DB.prepare('SELECT COUNT(*) AS count FROM d1_migrations').first<{
      count: number
    }>()
    migrationsApplied = Number(row?.count ?? 0)
    databaseConnected = true
  } catch {
    databaseConnected = false
  }

  // Sign-in and email limits need both the binding and their table.
  let authRateLimits = false
  try {
    await env.DB.prepare('SELECT key FROM rate_limits LIMIT 1').first()
    authRateLimits = Boolean(env.AUTH_RATE_LIMITER)
  } catch {
    authRateLimits = false
  }

  const authConfigured = Boolean(
    env.AUTH_PROVIDER === 'betterauth' && env.BETTER_AUTH_SECRET && env.BETTER_AUTH_URL,
  )
  const emailConfigured = Boolean(
    env.EMAIL_PROVIDER === 'resend' && env.EMAIL_FROM && env.RESEND_API_KEY,
  )
  const turnstileConfigured = Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY)
  const stripeMode = resolveStripeMode(env.STRIPE_SECRET_KEY)
  const ready =
    databaseConnected &&
    migrationsApplied > 0 &&
    authConfigured &&
    authRateLimits &&
    emailConfigured &&
    turnstileConfigured &&
    stripeMode === 'test'

  return Response.json(
    {
      adapters: {
        auth: state(authConfigured),
        authRateLimits: state(authRateLimits),
        email: state(emailConfigured),
        stripeMode,
        turnstile: state(turnstileConfigured),
      },
      database: { connected: databaseConnected, migrationsApplied },
      status: ready ? 'ready' : 'degraded',
    },
    {
      headers: { 'Cache-Control': 'no-store' },
      status: ready ? 200 : 503,
    },
  )
}

function resolveStripeMode(secret: string | undefined): StripeMode {
  if (!secret) return 'unconfigured'
  if (secret.startsWith('sk_test_') || secret.startsWith('rk_test_')) return 'test'
  if (secret.startsWith('sk_live_') || secret.startsWith('rk_live_')) return 'live'
  return 'unknown'
}

function state(configured: boolean): AdapterState {
  return configured ? 'configured' : 'unconfigured'
}
