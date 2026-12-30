/**
 * A `ref` for a message that replaces a form, so the keyboard and screen readers continue there.
 * The element needs `tabIndex={-1}`.
 */
export function focusOnMount(element: HTMLElement | null) {
  element?.focus()
}
