import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export type Handler = (input: { request: Request }) => Promise<Response>

const directory = fileURLToPath(new URL('../routes/', import.meta.url))

/** Every route file, whatever its extension, that handles more than GET. */
function filesThatChangeSomething() {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.[jt]sx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => {
      const code = readFileSync(path, 'utf8')
      return /\bserver\s*:/.test(code) && /\b(ANY|DELETE|PATCH|POST|PUT)\b/.test(code)
    })
    .map((path) => relative(directory, path).replaceAll('\\', '/'))
}

/** The handlers other than GET of each such route, by its address. */
export const changes = new Map<string, Record<string, Handler>>()
for (const file of filesThatChangeSomething()) {
  const { Route } = (await import(/* @vite-ignore */ `../routes/${file}`)) as {
    Route: { options: { server?: { handlers?: Record<string, Handler> } } }
  }
  const { GET: _read, ...handlers } = Route.options.server?.handlers ?? {}
  changes.set(`/${file.replace(/\.[jt]sx?$/, '')}`, handlers)
}
