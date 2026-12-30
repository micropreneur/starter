import { Button, Field, FieldError, FieldGroup, FieldLabel, Input } from '@micropreneur/elements'
import { useHydrated } from '@tanstack/react-router'
import { CircleCheck } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { focusOnMount } from './focus-on-mount'
import { TurnstileWidget } from './turnstile-widget'

export function SignInForm({
  callbackUrl = '/app',
  googleOAuth = false,
}: {
  callbackUrl?: string
  googleOAuth?: boolean
}) {
  return (
    <div className="grid gap-5">
      {googleOAuth ? <GoogleSignIn callbackUrl={callbackUrl} /> : null}
      <CredentialSignInForm callbackUrl={callbackUrl} />
    </div>
  )
}

export function SignUpForm({
  callbackUrl = '/app',
  googleOAuth = false,
  turnstileSiteKey,
}: {
  callbackUrl?: string
  googleOAuth?: boolean
  turnstileSiteKey?: string
}) {
  const [challengeResetKey, setChallengeResetKey] = useState(0)
  const [challengeToken, setChallengeToken] = useState<string>()
  const [error, setError] = useState<string>()
  const [created, setCreated] = useState(false)
  const [pending, setPending] = useState(false)
  const hydrated = useHydrated()

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(undefined)
    if (turnstileSiteKey && !challengeToken) {
      setError('Complete the verification challenge before creating your account.')
      return
    }
    setPending(true)

    const form = new FormData(event.currentTarget)
    const response = await fetch('/api/sign-up', {
      body: JSON.stringify({
        callbackUrl,
        email: form.get('email'),
        name: form.get('name'),
        turnstileToken: challengeToken,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    })

    if (!response.ok) {
      setError(await readError(response))
      setPending(false)
      if (turnstileSiteKey) setChallengeResetKey((value) => value + 1)
      return
    }

    setCreated(true)
    setPending(false)
  }

  if (created) {
    return (
      <div
        className="grid gap-4 rounded-lg border bg-muted/30 p-4 outline-none"
        ref={focusOnMount}
        role="status"
        tabIndex={-1}
      >
        <CircleCheck className="size-5 text-mp-brand-highlight" />
        <div>
          <p className="text-sm font-medium">Check your email to continue.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Open the link we send to confirm your address and choose a password. If you already
            confirmed this address, sign in instead.
          </p>
        </div>
        <a
          className="text-sm font-medium text-primary underline-offset-4 hover:underline"
          href={`/sign-in?callbackUrl=${encodeURIComponent(callbackUrl)}`}
        >
          Go to sign in →
        </a>
      </div>
    )
  }

  return (
    <div className="grid gap-5">
      {googleOAuth ? <GoogleSignIn callbackUrl={callbackUrl} /> : null}
      <form method="post" onSubmit={onSubmit}>
        <FieldGroup>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sign-up-name">Your name</FieldLabel>
              <Input autoComplete="name" id="sign-up-name" name="name" required />
            </Field>
            <Field>
              <FieldLabel htmlFor="sign-up-email">Email</FieldLabel>
              <Input autoComplete="email" id="sign-up-email" name="email" required type="email" />
            </Field>
          </div>
          <p className="text-sm text-muted-foreground">
            We will email you a link to confirm your address and choose a password. You name your
            workspace after signing in.
          </p>

          {turnstileSiteKey ? (
            <TurnstileWidget
              action="sign_up"
              key={challengeResetKey}
              onTokenChange={setChallengeToken}
              siteKey={turnstileSiteKey}
            />
          ) : null}

          {error ? <FieldError>{error}</FieldError> : null}
          <Button className="mt-1 w-full" disabled={!hydrated || pending} type="submit">
            {pending ? 'Creating your account…' : 'Create account'}
          </Button>
        </FieldGroup>
      </form>
    </div>
  )
}

export function PasswordResetRequestForm({
  callbackUrl,
  turnstileSiteKey,
}: {
  /** Where to go after choosing the password. The page passes a checked address. */
  callbackUrl?: string
  turnstileSiteKey?: string
}) {
  const [challengeResetKey, setChallengeResetKey] = useState(0)
  const [challengeToken, setChallengeToken] = useState<string>()
  const [message, setMessage] = useState<string>()
  const [pending, setPending] = useState(false)
  const hydrated = useHydrated()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (turnstileSiteKey && !challengeToken) {
      setMessage('Complete the verification challenge before requesting a reset link.')
      return
    }
    setPending(true)
    const form = new FormData(event.currentTarget)
    const passwordPage = new URL('/reset-password', window.location.origin)
    if (callbackUrl) passwordPage.searchParams.set('callbackUrl', callbackUrl)
    const response = await fetch('/api/request-password-reset', {
      body: JSON.stringify({
        email: form.get('email'),
        redirectTo: passwordPage.toString(),
        turnstileToken: challengeToken,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    })
    setMessage(await readError(response))
    setPending(false)
    if (turnstileSiteKey) setChallengeResetKey((value) => value + 1)
  }

  return (
    <form method="post" onSubmit={submit}>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="password-reset-email">Email</FieldLabel>
          <Input
            autoComplete="email"
            id="password-reset-email"
            name="email"
            required
            type="email"
          />
        </Field>
        {turnstileSiteKey ? (
          <TurnstileWidget
            action="password_reset"
            key={challengeResetKey}
            onTokenChange={setChallengeToken}
            siteKey={turnstileSiteKey}
          />
        ) : null}
        {message ? (
          <p
            className="rounded-md border bg-muted/30 p-3 text-sm text-muted-foreground"
            role="status"
          >
            {message}
          </p>
        ) : null}
        <Button className="w-full" disabled={!hydrated || pending} type="submit">
          {pending ? 'Sending…' : 'Send reset link'}
        </Button>
      </FieldGroup>
    </form>
  )
}

export function WorkspaceOnboardingFields({ idPrefix }: { idPrefix: string }) {
  return (
    <Field>
      <FieldLabel htmlFor={`${idPrefix}-workspace-name`}>Workspace name</FieldLabel>
      <Input
        autoComplete="organization"
        id={`${idPrefix}-workspace-name`}
        maxLength={80}
        minLength={2}
        name="workspaceName"
        placeholder="Acme Studio"
        required
      />
    </Field>
  )
}

function CredentialSignInForm({ callbackUrl }: { callbackUrl: string }) {
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)
  const hydrated = useHydrated()

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(undefined)
    setPending(true)

    const form = new FormData(event.currentTarget)
    const response = await fetch('/api/sign-in', {
      body: JSON.stringify(Object.fromEntries(form.entries())),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    })

    if (!response.ok) {
      setError(await readError(response))
      setPending(false)
      return
    }

    window.location.assign(callbackUrl)
  }

  return (
    <form method="post" onSubmit={onSubmit}>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="sign-in-email">Email</FieldLabel>
          <Input autoComplete="email" id="sign-in-email" name="email" required type="email" />
        </Field>
        <Field>
          <div className="flex items-center justify-between gap-3">
            <FieldLabel htmlFor="sign-in-password">Password</FieldLabel>
            <a
              className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              href="/forgot-password"
            >
              Forgot password?
            </a>
          </div>
          <Input
            autoComplete="current-password"
            id="sign-in-password"
            minLength={8}
            name="password"
            required
            type="password"
          />
        </Field>
        {error ? <FieldError>{error}</FieldError> : null}
        <Button className="w-full" disabled={!hydrated || pending} type="submit">
          {pending ? 'Signing in…' : 'Sign in'}
        </Button>
      </FieldGroup>
    </form>
  )
}

function GoogleSignIn({ callbackUrl = '/app' }: { callbackUrl?: string }) {
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)

  async function signIn() {
    setPending(true)
    setError(undefined)
    const response = await fetch('/api/sign-in-social', {
      body: JSON.stringify({
        callbackUrl: `${window.location.origin}${callbackUrl}`,
        provider: 'google',
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    })
    const body = (await response.json().catch(() => null)) as {
      error?: string
      message?: string
      url?: string
    } | null
    if (!response.ok || !body?.url) {
      setError(body?.message ?? body?.error ?? 'Google sign-in could not be started.')
      setPending(false)
      return
    }
    window.location.assign(body.url)
  }

  return (
    <div className="grid gap-3">
      <Button disabled={pending} onClick={() => void signIn()} type="button" variant="outline">
        {pending ? 'Opening Google…' : 'Continue with Google'}
      </Button>
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        or use email
        <span className="h-px flex-1 bg-border" />
      </div>
      {error ? <FieldError>{error}</FieldError> : null}
    </div>
  )
}

export async function readError(response: Response) {
  const body = (await response.json().catch(() => null)) as {
    message?: string
    error?: string
  } | null
  return body?.message ?? body?.error ?? `Authentication failed (${response.status}).`
}
