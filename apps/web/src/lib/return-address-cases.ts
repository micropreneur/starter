// Test data only. Nothing in the app imports this file.

const marks = [...'/\\.@\t\n\r'].flatMap((mark) => {
  const code = mark.charCodeAt(0).toString(16).padStart(2, '0')
  return [...new Set([mark, `%${code}`, `%${code.toUpperCase()}`])]
})

/** Every combination of up to `length` marks between `start` and the name of another site. */
export function buildAddresses(start: string, length: number): string[] {
  let combinations = ['']
  let all = combinations
  for (let size = 0; size < length; size++) {
    combinations = combinations.flatMap((text) => marks.map((mark) => text + mark))
    all = all.concat(combinations)
  }
  return all.map((text) => `${start}${text}other.example/a`)
}

/** Whether an address is a plain path on the site, with or without the site's origin in front. */
export function staysOnSite(address: string, site: string): boolean {
  const isPath = /^\/(?!\/)/.test(address)
  const isOnSite =
    address === site || ['/', '?', '#'].some((mark) => address.startsWith(site + mark))
  if (!isPath && (!isOnSite || address.includes('\\'))) return false
  try {
    const { origin, pathname } = new URL(address, site)
    const readings = [pathname, decodeURIComponent(pathname)]
    return origin === site && readings.every((path) => new URL(path, site).origin === site)
  } catch {
    return false
  }
}
