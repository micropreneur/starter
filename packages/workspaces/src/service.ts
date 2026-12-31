import { type Database, workspaceMembers, workspaces } from '@micropreneur/db'
import { and, eq } from 'drizzle-orm'

import {
  type WorkspaceOnboardingInput,
  type WorkspacePrimaryGoal,
  type WorkspaceProductType,
  workspaceAvatarSchema,
  workspaceOnboardingSchema,
} from './schema'

export interface WorkspaceUser {
  email: string
  id: string
  name: string
}

export interface ActiveWorkspace {
  avatarUrl: string | null
  id: string
  kind: 'personal'
  name: string
  onboardingComplete: boolean
  primaryGoal: WorkspacePrimaryGoal | null
  productType: WorkspaceProductType | null
  role: 'owner'
}

export type WorkspaceAccessReason = 'membership_inactive' | 'membership_missing'

export class WorkspaceAccessError extends Error {
  override readonly name = 'WorkspaceAccessError'

  constructor(readonly reason: WorkspaceAccessReason) {
    super(
      reason === 'membership_inactive'
        ? 'The personal workspace membership is inactive.'
        : 'An active personal workspace membership is required.',
    )
  }
}

export function personalWorkspaceId(userId: string): string {
  return `personal:${userId}`
}

export function personalWorkspaceName(user: WorkspaceUser): string {
  const ownerName = user.name.trim() || user.email.trim()
  return `${ownerName}'s workspace`
}

/** Provision the one workspace Free Starter permits. Safe to retry after auth callbacks. */
export async function bootstrapPersonalWorkspace(
  database: Database,
  user: WorkspaceUser,
): Promise<ActiveWorkspace> {
  const workspaceId = personalWorkspaceId(user.id)
  const now = new Date()

  await database.batch([
    database
      .insert(workspaces)
      .values({
        createdByUserId: user.id,
        id: workspaceId,
        kind: 'personal',
        name: personalWorkspaceName(user),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing(),
    database
      .insert(workspaceMembers)
      .values({
        createdAt: now,
        role: 'owner',
        status: 'active',
        updatedAt: now,
        userId: user.id,
        workspaceId,
      })
      .onConflictDoNothing(),
  ])

  return requireActiveWorkspace(database, user.id)
}

export async function completePersonalWorkspaceOnboarding(
  database: Database,
  authenticatedUserId: string,
  input: WorkspaceOnboardingInput,
): Promise<ActiveWorkspace> {
  const parsed = workspaceOnboardingSchema.parse(input)
  const workspace = await requireActiveWorkspace(database, authenticatedUserId)

  await database
    .update(workspaces)
    .set({
      name: parsed.name,
      onboardingCompletedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(eq(workspaces.id, workspace.id), eq(workspaces.createdByUserId, authenticatedUserId)),
    )

  return requireActiveWorkspace(database, authenticatedUserId)
}

/** Update the current personal workspace image from authenticated identity only. */
export async function updatePersonalWorkspaceAvatar(
  database: Database,
  authenticatedUserId: string,
  avatarUrl: string | null,
): Promise<ActiveWorkspace> {
  const parsed = workspaceAvatarSchema.parse(avatarUrl)
  const workspace = await requireActiveWorkspace(database, authenticatedUserId)

  await database
    .update(workspaces)
    .set({ avatarUrl: parsed, updatedAt: new Date() })
    .where(
      and(eq(workspaces.id, workspace.id), eq(workspaces.createdByUserId, authenticatedUserId)),
    )

  return requireActiveWorkspace(database, authenticatedUserId)
}

/** Resolve the personal workspace from authenticated identity only. */
export async function requireActiveWorkspace(
  database: Database,
  authenticatedUserId: string,
): Promise<ActiveWorkspace> {
  const [membership] = await database
    .select({
      avatarUrl: workspaces.avatarUrl,
      id: workspaces.id,
      kind: workspaces.kind,
      name: workspaces.name,
      onboardingCompletedAt: workspaces.onboardingCompletedAt,
      primaryGoal: workspaces.primaryGoal,
      productType: workspaces.productType,
      role: workspaceMembers.role,
      status: workspaceMembers.status,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(eq(workspaceMembers.userId, authenticatedUserId))
    .limit(1)

  if (!membership) throw new WorkspaceAccessError('membership_missing')
  if (membership.status !== 'active') throw new WorkspaceAccessError('membership_inactive')

  return {
    avatarUrl: membership.avatarUrl,
    id: membership.id,
    kind: membership.kind,
    name: membership.name,
    onboardingComplete: membership.onboardingCompletedAt !== null,
    primaryGoal: membership.primaryGoal,
    productType: membership.productType,
    role: membership.role,
  }
}
