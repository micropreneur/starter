import { env as cloudflareEnv } from 'cloudflare:workers'
import type { AuthUser } from '@micropreneur/auth'
import { createDb } from '@micropreneur/db'
import {
  type ActiveWorkspace,
  bootstrapPersonalWorkspace,
  completePersonalWorkspaceOnboarding,
  requireActiveWorkspace,
  WorkspaceAccessError,
  workspaceOnboardingSchema,
} from '@micropreneur/workspaces'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'

import type { WebEnv } from '../env'
import { getAuth } from './auth.server'

/** Build the authenticated application context without accepting tenant identity from the client. */
export const getAppContext = createServerFn({ method: 'GET' }).handler(async () => {
  const user = await getAuth().getUser(getRequestHeaders())
  if (!user) return null

  const workspace = await requireWorkspaceForVisitor(user)
  return { user, workspace }
})

export const completeWorkspaceOnboarding = createServerFn({ method: 'POST' })
  .validator(workspaceOnboardingSchema)
  .handler(async ({ data }) => {
    const user = await getAuth().requireUser(getRequestHeaders())
    return completePersonalWorkspaceOnboarding(database(), user.id, data)
  })

/**
 * Resolve the signed-in visitor's workspace, first creating it if it is missing. It is missing when
 * creating it failed while the account was being created. An inactive membership stays closed.
 */
async function requireWorkspaceForVisitor(user: AuthUser): Promise<ActiveWorkspace> {
  try {
    return await requireActiveWorkspace(database(), user.id)
  } catch (error) {
    if (!(error instanceof WorkspaceAccessError) || error.reason !== 'membership_missing') {
      throw error
    }
    return bootstrapPersonalWorkspace(database(), user)
  }
}

function database() {
  const env = cloudflareEnv as unknown as WebEnv
  return createDb(env.DB)
}
