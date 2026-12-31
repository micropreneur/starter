import {
  Button,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
} from '@micropreneur/elements'
import { createFileRoute, Link, useHydrated } from '@tanstack/react-router'
import { type FormEvent, useState } from 'react'
import { z } from 'zod'

import { AuthPageShell } from '../components/auth-page-shell'
import { focusOnMount } from '../components/focus-on-mount'
import { getPasswordLinkAccount } from '../lib/auth.functions'
import { safeAuthCallbackPath } from '../lib/auth-redirect'
import { privatePageHead } from '../lib/seo'

export const Route = createFileRoute('/reset-password')({
  head: () => privatePageHead('Choose a password'),
  validateSearch: z.object({ callbackUrl: z.string().optional(), token: z.string().optional() }),
  loaderDeps: ({ search }) => ({ token: search.token }),
  loader: async ({ deps }) => ({
    account: deps.token ? await getPasswordLinkAccount({ data: deps.token }) : null,
  }),
  component: ResetPasswordPage,
})

function ResetPasswordPage() {
  const { account } = Route.useLoaderData()
  const { callbackUrl, token } = Route.useSearch()
  const next = callbackUrl === undefined ? undefined : safeAuthCallbackPath(callbackUrl)
  const [error, setError] = useState<string>()
  const [refused, setRefused] = useState(false)
  const [complete, setComplete] = useState(false)
  const [pending, setPending] = useState(false)
  const hydrated = useHydrated()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(undefined)
    setPending(true)
    const form = new FormData(event.currentTarget)
    const response = await fetch('/api/reset-password', {
      body: JSON.stringify({ newPassword: form.get('password'), token }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    })
    if (response.ok) setComplete(true)
    else if (response.status === 400) setRefused(true)
    else {
      const body = (await response.json().catch(() => null)) as { message?: string } | null
      setError(
        (response.status === 429 ? body?.message : undefined) ??
          'Your password could not be saved. Please try again.',
      )
    }
    setPending(false)
  }

  if (!account || refused) {
    return (
      <AuthPageShell
        description="Emailed links work once and expire after one hour."
        eyebrow="Account access"
        title="This link no longer works"
      >
        <div
          className="grid gap-4 text-sm outline-none"
          ref={refused ? focusOnMount : undefined}
          tabIndex={-1}
        >
          <p>If you have already chosen a password, sign in. Otherwise, request another link.</p>
          <a className="font-medium underline underline-offset-4" href={next ?? '/sign-in'}>
            Sign in
          </a>
          <Link
            className="underline underline-offset-4"
            search={{ callbackUrl: next }}
            to="/forgot-password"
          >
            Request another link
          </Link>
        </div>
      </AuthPageShell>
    )
  }

  const confirming = !account.confirmed
  return (
    <AuthPageShell
      description="Emailed links work once and expire after one hour."
      eyebrow={confirming ? 'Confirm your email address' : 'Account recovery'}
      title={confirming ? 'Choose your password' : 'Choose a new password'}
    >
      {complete ? (
        <div
          className="grid gap-4 rounded-lg border bg-muted/30 p-4 text-sm outline-none"
          ref={focusOnMount}
          role="status"
          tabIndex={-1}
        >
          <p>
            {confirming
              ? 'Your email address is confirmed. You can now sign in with your password.'
              : 'Your password has been updated. You can now sign in with it.'}
          </p>
          <a className="font-medium underline underline-offset-4" href={next ?? '/sign-in'}>
            Continue to sign in
          </a>
        </div>
      ) : (
        <form method="post" onSubmit={submit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="password-account">Email</FieldLabel>
              {/* Lets a password manager save the address together with the password. */}
              <Input
                autoComplete="username"
                id="password-account"
                name="email"
                readOnly
                type="email"
                value={account.email}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="new-password">
                {confirming ? 'Password' : 'New password'}
              </FieldLabel>
              <Input
                aria-describedby="new-password-hint"
                autoComplete="new-password"
                id="new-password"
                minLength={8}
                name="password"
                required
                type="password"
              />
              <FieldDescription id="new-password-hint">
                Use at least eight characters.
              </FieldDescription>
            </Field>
            {error ? <FieldError>{error}</FieldError> : null}
            <Button className="w-full" disabled={!hydrated || pending} type="submit">
              {pending ? 'Saving…' : confirming ? 'Confirm and save password' : 'Update password'}
            </Button>
          </FieldGroup>
        </form>
      )}
    </AuthPageShell>
  )
}
