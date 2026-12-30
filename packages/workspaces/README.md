# `@micropreneur/workspaces`

This package owns Free Starter's single-member workspace and onboarding seam. Each account receives
one personal workspace and one active owner membership. Its owner names it on `/onboarding` after
first signing in. Sign-up does not ask, because the address is not confirmed yet.

`bootstrapPersonalWorkspace` is idempotent and uses a deterministic workspace ID.
The web app calls it when an account is created, and again on a signed-in visit if that first attempt
failed and the person has no workspace membership.
`requireActiveWorkspace` resolves ownership from the authenticated user ID and fails closed for
missing or inactive memberships. No client route or form chooses a workspace ID.

Free Starter deliberately omits workspace creation, switching, organizations, invitations, team
management, custom roles, ownership transfer, workspace billing, and custom domains. Starter Pro
can add those capabilities without changing the onboarding vocabulary or the server-side ownership
rule.
