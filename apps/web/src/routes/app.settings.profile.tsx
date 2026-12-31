import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { ProfileSettings } from '../components/account-settings'
import { getAccountOverview } from '../lib/auth.functions'
import { addressLinkNotice } from '../lib/sign-in-notice'

export const Route = createFileRoute('/app/settings/profile')({
  // Set when a link that changes the address is refused.
  validateSearch: z.object({ error: z.string().optional().catch('unknown') }),
  loader: () => getAccountOverview(),
  component: ProfileSettingsPage,
})

function ProfileSettingsPage() {
  const account = Route.useLoaderData()
  const { workspace } = Route.useRouteContext()
  const { error } = Route.useSearch()
  return (
    <ProfileSettings
      account={account}
      linkNotice={addressLinkNotice(error)}
      workspace={workspace}
    />
  )
}
