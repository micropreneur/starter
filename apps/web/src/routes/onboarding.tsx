import { Button, FieldError, FieldGroup } from '@micropreneur/elements'
import { createFileRoute, redirect, useHydrated } from '@tanstack/react-router'
import { type FormEvent, useState } from 'react'
import { z } from 'zod'
import { WorkspaceOnboardingFields } from '../components/auth-forms'
import { AuthPageShell } from '../components/auth-page-shell'
import { safeAuthCallbackPath } from '../lib/auth-redirect'
import { privatePageHead } from '../lib/seo'
import { completeWorkspaceOnboarding, getAppContext } from '../lib/workspace.functions'

export const Route = createFileRoute('/onboarding')({
  head: () => privatePageHead('Workspace setup'),
  validateSearch: z.object({ callbackUrl: z.string().optional() }),
  beforeLoad: async ({ search }) => {
    const next = safeAuthCallbackPath(search.callbackUrl)
    const context = await getAppContext()
    if (!context) throw redirect({ to: '/sign-in' })
    if (context.workspace.onboardingComplete) throw redirect({ href: next })
    return { ...context, next }
  },
  component: OnboardingPage,
})

function OnboardingPage() {
  const { next, user } = Route.useRouteContext()
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)
  const hydrated = useHydrated()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(undefined)
    setPending(true)
    const form = new FormData(event.currentTarget)

    try {
      await completeWorkspaceOnboarding({
        data: {
          name: String(form.get('workspaceName') ?? ''),
        },
      })
      window.location.assign(next)
    } catch {
      setError('Your workspace could not be updated. Please try again.')
      setPending(false)
    }
  }

  return (
    <AuthPageShell
      description={`Welcome, ${user.name}. Name your personal workspace before opening the dashboard.`}
      eyebrow="One last step"
      title="Shape your personal workspace"
    >
      <form method="post" onSubmit={submit}>
        <FieldGroup>
          <WorkspaceOnboardingFields idPrefix="onboarding" />
          {error ? <FieldError>{error}</FieldError> : null}
          <Button className="w-full" disabled={!hydrated || pending} type="submit">
            {pending ? 'Preparing your dashboard…' : 'Open my dashboard'}
          </Button>
        </FieldGroup>
      </form>
    </AuthPageShell>
  )
}
