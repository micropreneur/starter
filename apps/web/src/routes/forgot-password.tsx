import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { PasswordResetRequestForm } from '../components/auth-forms'
import { AuthPageShell } from '../components/auth-page-shell'
import { getAuthCapabilities } from '../lib/auth.functions'
import { safeAuthCallbackPath } from '../lib/auth-redirect'
import { privatePageHead } from '../lib/seo'

export const Route = createFileRoute('/forgot-password')({
  head: () => privatePageHead('Reset password'),
  validateSearch: z.object({ callbackUrl: z.string().optional() }),
  loader: () => getAuthCapabilities(),
  component: ForgotPasswordPage,
})

function ForgotPasswordPage() {
  const { turnstileSiteKey } = Route.useLoaderData()
  const { callbackUrl } = Route.useSearch()
  // Set when someone asks for another link, so the next email leads back to the same place.
  const next = callbackUrl === undefined ? undefined : safeAuthCallbackPath(callbackUrl)
  return (
    <AuthPageShell
      description="We will send a single-use link if an account exists for the address."
      eyebrow="Account recovery"
      title="Reset your password"
    >
      <PasswordResetRequestForm callbackUrl={next} turnstileSiteKey={turnstileSiteKey} />
      <p className="mt-6 text-center text-sm text-muted-foreground">
        Remembered it?{' '}
        <a
          className="font-medium text-foreground underline-offset-4 hover:underline"
          href={next ?? '/sign-in'}
        >
          Return to sign in
        </a>
      </p>
    </AuthPageShell>
  )
}
