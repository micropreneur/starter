export type AuthProvider = 'betterauth' | 'descope'

export interface AuthUser {
  id: string
  email: string
  name: string
  image?: string | null
}

export interface AuthSession {
  user: AuthUser
  expiresAt: Date
}

export interface SignInInput {
  email: string
  password: string
}

export interface SignUpInput {
  callbackUrl?: string
  email: string
  name: string
  /**
   * Leave out when addresses must be confirmed: the owner chooses the password from the emailed
   * link, and one given here never works after that.
   */
  password?: string
}

export interface PasswordLinkAccount {
  /** Whether the address was already confirmed before this link is used. */
  confirmed: boolean
  email: string
}

export type SocialProvider = 'google'

export interface SocialSignInInput {
  callbackUrl: string
  /** Where to go when the sign-in fails. Gets the reason as an `error` code. */
  errorCallbackUrl?: string
  provider: SocialProvider
}

export interface PasswordResetRequestInput {
  email: string
  redirectTo: string
}

export interface ResetPasswordInput {
  newPassword: string
  token: string
}

export interface UpdateUserInput {
  image?: string | null
  name?: string
}

export interface ChangeEmailInput {
  callbackUrl: string
  newEmail: string
}

export interface ChangePasswordInput {
  currentPassword: string
  newPassword: string
}

export interface DeleteUserInput {
  callbackUrl: string
  password?: string
}

export interface AuthAccount {
  provider: 'credential' | SocialProvider | (string & {})
}

/**
 * Provider-neutral, web-standard auth boundary.
 *
 * Application routes may depend on this interface; provider SDKs stay inside
 * adapter modules. Responses deliberately preserve provider Set-Cookie headers.
 */
export interface AuthPort {
  readonly provider: AuthProvider
  getSession(headers: Headers): Promise<AuthSession | null>
  getUser(headers: Headers): Promise<AuthUser | null>
  requireUser(headers: Headers): Promise<AuthUser>
  signIn(input: SignInInput, headers: Headers): Promise<Response>
  signInSocial(input: SocialSignInInput, headers: Headers): Promise<Response>
  /**
   * Emails a confirmation link for a new account and for a known one that is still unconfirmed. An
   * adapter must not let a password, linked account or session from before the address was confirmed
   * work afterwards.
   */
  signUp(input: SignUpInput, headers: Headers): Promise<Response>
  signOut(headers: Headers): Promise<Response>
  sendVerificationEmail(email: string, callbackUrl: string, headers: Headers): Promise<Response>
  requestPasswordReset(input: PasswordResetRequestInput, headers: Headers): Promise<Response>
  /** The account an emailed password link belongs to, or null when the link no longer works. */
  getPasswordLinkAccount(token: string): Promise<PasswordLinkAccount | null>
  resetPassword(input: ResetPasswordInput, headers: Headers): Promise<Response>
  updateUser(input: UpdateUserInput, headers: Headers): Promise<Response>
  changeEmail(input: ChangeEmailInput, headers: Headers): Promise<Response>
  changePassword(input: ChangePasswordInput, headers: Headers): Promise<Response>
  listAccounts(headers: Headers): Promise<AuthAccount[]>
  deleteUser(input: DeleteUserInput, headers: Headers): Promise<Response>
  handleRequest(request: Request): Promise<Response>
}

export class UnauthorizedError extends Error {
  override readonly name = 'UnauthorizedError'

  constructor() {
    super('Authentication required')
  }
}
