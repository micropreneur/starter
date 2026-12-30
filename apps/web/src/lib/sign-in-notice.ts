const notices: Record<string, string> = {
  access_denied: 'Google sign-in was cancelled.',
  // Says the same whether an account exists or not.
  address_not_confirmed:
    'Google cannot sign you in until this email address is confirmed here. If we have just sent you an email, open its link. Otherwise, use “Forgot password?” to get one.',
  link_expired: 'That link no longer works. Sign in and ask for a new one.',
}

/** Explains on the settings page why a link did not change the address. Never says whose link it is. */
export function addressLinkNotice(error: string | undefined): string | undefined {
  if (error === undefined) return undefined
  return error === 'other_account'
    ? 'This link is for a different account. Sign out, then open the link again.'
    : 'That link no longer works. Your current email address is shown below. To change it, ask for a new link.'
}

/** Explains the `error` code in the sign-in page's address. The code itself is never shown. */
export function signInNotice(error: string | undefined): string | undefined {
  if (error === undefined) return undefined
  return Object.hasOwn(notices, error)
    ? notices[error]
    : 'Sign-in could not be completed. Please try again.'
}
