# Deploy to Cloudflare

> Create the D1 database, configure Worker bindings and secrets, apply remote migrations, and deploy deliberately.

The web app targets Cloudflare Workers and declares its bindings in `apps/web/wrangler.jsonc`.
Deployment is an explicit operator action; repository tests and agent workflows do not deploy.

## Documentation Worker

`apps/docs` is a separate stateless Worker that serves documentation assets, the public read-only
MCP endpoint, Agent Skill discovery, and the staged Elements Free registry. It does not use D1,
Durable Objects, or authentication.

Forks should choose their own domains. Production domains are intentionally absent from the
committed Wrangler configuration. After a successful local build, an operator can deploy with:

```bash
pnpm --filter docs build
pnpm --filter docs exec wrangler deploy \
  --strict \
  --domain docs.example.com \
  --domain elements.example.com \
  --var PUBLIC_DOCS_ORIGIN:https://docs.example.com \
  --var ELEMENTS_REGISTRY_URL:https://elements.example.com/r
```

The two custom domains point at one Worker. The request hostname decides whether the Worker serves
docs or registry files. Preview and localhost hosts keep `/mcp` and `/r/*` on one origin.

Optionally add `--var ELEMENTS_CATALOG_URL:https://www.example.com/elements` to send visitors who
open the registry hostname's root to a public component catalog. Without it, they are redirected to
the Elements install guide. Registry item URLs under `/r/*` are unaffected either way.

## What the Worker uses

| Cloudflare service | Binding | Purpose |
| --- | --- | --- |
| Workers | application entrypoint | TanStack Start server and assets |
| D1 | `DB` | auth, workspaces, registry, and billing state |
| Durable Objects | `REALTIME_ROOM` | authenticated realtime echo seam |
| R2 | `FILES` | optional authenticated avatar and workspace-logo objects |
| Rate Limiting | `AUTH_RATE_LIMITER` | authentication and upload-grant abuse controls |

The Worker enables `nodejs_compat`, source maps, and observability. Realtime behavior remains off
until `REALTIME_ENABLED=true`.

## Create the database

Authenticate Wrangler and create a database for the fork:

```bash
pnpm --dir apps/web wrangler login
pnpm --dir apps/web wrangler d1 create my-product-db
```

Replace the placeholder `database_name` and `database_id` in `apps/web/wrangler.jsonc`. Rename the
Worker from `micropreneur-starter-web` before the first deployment.

## Configure secrets

Set a unique Better Auth secret first:

```bash
pnpm --dir apps/web wrangler secret put BETTER_AUTH_SECRET
```

Add provider secrets only for integrations you actually enable. Never place real values in
`wrangler.jsonc`, `.env.example`, or `.dev.vars.example`.

Set `BETTER_AUTH_URL` to the final HTTPS origin. Google OAuth callback configuration must use the
same origin.

## Configure public pages

Customize `apps/web/site.config.mjs` first. It is the single source for the product name, brand,
repository, documentation, support contact, footer links, and deterministic social-image copy. Run
`pnpm --filter web og:build` after changing it and commit both generated social assets.

Set `VITE_PUBLIC_SITE_URL` in the web app's build environment to the fork's final HTTPS origin. It
controls canonical links, Open Graph URLs, `sitemap.xml`, and `robots.txt`. Indexable marketing,
blog, sitemap, and robots requests return a configuration error while the upstream origin or core
identity remains, so a fork cannot silently advertise the wrong site. Authentication, API, and
application routes remain available if this SEO configuration is incomplete.

The `/legal`, `/privacy`, and `/terms` routes are starter templates, not finished policies. Replace
every bracketed placeholder and make each claim match the deployed product. Keep
`VITE_PUBLIC_LEGAL_PAGES_INDEXABLE=false` while that work is incomplete. After the fork owner has
approved the final pages, set the build-time value to `true`; the pages then allow indexing and
appear in `sitemap.xml`.

These are Vite build-time values, not Worker runtime secrets. Set them before `pnpm --filter web
build` or `pnpm --filter web cf:deploy`.

## Limits on tries

Limits on sign-in, sign-up, passwords, and emails are on by default. They need the
`AUTH_RATE_LIMITER` entry in `apps/web/wrangler.jsonc`, which Wrangler creates when you deploy, and
the `rate_limits` table in D1, which the migrations create.

| What is limited | Limit | Counted in |
| --- | --- | --- |
| Requests from one network to one form | 10 a minute | `AUTH_RATE_LIMITER` |
| Wrong passwords for one account from one network | 5 in 15 minutes | D1 |
| Wrong passwords for one account from everywhere | 20 in 10 minutes | D1 |
| Wrong current passwords from one signed-in user | 5 in 15 minutes | D1 |
| Requests for one kind of email to one address | 1 a minute, 5 an hour | D1 |
| Changes of address asked for by one person | 5 an hour | D1 |
| Requests for an email from one network | 100 an hour | D1 |
| Emails of one kind delivered to one address | 6 a minute, 24 an hour | D1 |

Every refusal is a `429` with a `Retry-After` header and a message that says when to try again.
Requests for an email count the address whether or not it has an account, so their answer does not
show which addresses do. The limit on an account from everywhere passes over a network its owner
signed in from in the last 30 days, and a password reset by email lifts the limits on wrong
passwords. The cost is that, while an account is blocked everywhere, someone on a network its owner
used can tell from the answer to a sign-in that the account exists.

People at one event, school, or office often share one network. If you expect more than ten of them
to send the same form in the same minute, or a hundred emails in an hour, raise those numbers first.
They are at the top of `apps/web/src/lib/rate-limits.server.ts` and in `wrangler.jsonc`. File uploads
use the same binding, so its number also changes how many uploads one person may start.

Cloudflare counts per location and for at most a minute, so the binding only slows down a single
network. The other counts are in D1, which every copy of the Worker shares. Whenever a new count
starts, up to 100 old rows are removed after the answer is sent, so no scheduled job is needed. The
table holds email and network addresses only as hashes made with `BETTER_AUTH_SECRET`. After you
change that secret, those counts and all known networks start again.

The limits also apply in local development. To start again after trying them out:

```bash
pnpm --dir apps/web wrangler d1 execute DB --local --command "DELETE FROM rate_limits"
```

Workers in one Cloudflare account that use the same `namespace_id` share its counts, so give each app
its own number. If the binding is missing, the Worker logs an error and counts those requests in D1.
If the table is missing, these fail with a `500` until you apply the migration: sign-in with a
password, sign-up, asking for a reset or confirmation email, and in settings changing the password,
changing the email address, and deleting the account. People who are signed in stay signed in, and
emailed links, Google sign-in, and sign-out still work. In both cases `/api/readiness` reports
`authRateLimits: "unconfigured"` with status `503`.

### Upgrading an existing app

1. Apply the `0004_rate_limits` migration before you deploy the new code. The earlier version of the
   app does not use the table, so it keeps working with it. If your app already has a migration with
   the number `0004`, do not copy this one. Take over the `rateLimits` table in
   `packages/db/src/schema.ts` and run `pnpm --filter @micropreneur/db db:generate`.
2. Check that `apps/web/wrangler.jsonc` still has the `AUTH_RATE_LIMITER` entry under `ratelimits`,
   with a `namespace_id` that no other app in your Cloudflare account uses.
3. Sign-up takes only a name and an email address. `/api/sign-up` ignores a password or workspace
   name, so remove those fields from a sign-up form of your own. People choose the password from the
   emailed link and name the workspace on `/onboarding`.
4. Someone who signed up before the upgrade but has not confirmed the address chooses a password
   again, with a new link from "Forgot password?". Confirmed accounts keep their password.
5. A return address must be a path on this site, or the same path with your site's origin in front.
   The pages use `/app` instead of anything else, and the routes answer with a `400`.
6. Of Better Auth's own endpoints under `/api/auth/`, only the links in emails, the Google callback,
   and its error page still answer. The others give `404`. Use the routes under `/api/`, such as
   `/api/sign-in`, or add one of your own. The list is in `apps/web/src/lib/auth-ingress.server.ts`.
7. The sign-in, sign-up, sign-out, and password routes now refuse a request without an `Origin`
   header from your own site. Pages send it by themselves. Scripts and mobile apps must add it.
8. A route of your own that takes a password or sends an email should start like
   `routes/api/sign-in.ts`. A test fails for each new route until it is listed as limited or reviewed.
9. An auth adapter of your own needs `getPasswordLinkAccount`, and an email adapter with its own
   templates needs `change_email`. `completePersonalWorkspaceOnboardingForEmail` is gone. Use
   `completePersonalWorkspaceOnboarding` with the ID of the signed-in user.
10. In tests that sign up or ask for an email more than once, clear the `rate_limits` table in
    between.

### Going back to the earlier version

Deploy the earlier version again and leave the `rate_limits` table in place. That version does not
use it, and you can deploy the new one again later without another migration. Accounts and sessions
keep working. A confirmation link sent by the new version still sets a password there, but does not
confirm the address. While the earlier version runs, the limits on this page do not apply. Do not
remove the table while the new version runs.

## Migrate and deploy

Inspect generated migrations, apply them to the configured remote database, then deploy:

```bash
pnpm --filter @micropreneur/db db:generate
pnpm --filter @micropreneur/db db:migrate:remote
pnpm turbo typecheck lint build test
pnpm --filter web cf:deploy
```

<Callout type="warning" title="Remote state changes">
  Remote migrations and deployment affect Cloudflare resources. Run them only against the account
  and database you resolved intentionally.
</Callout>

## After deployment

Verify the public landing page, credential authentication, onboarding, registry isolation, and
every configured provider path. A successful upload proves only that the Worker deployed; it does
not prove OAuth callbacks, email delivery, or Stripe webhooks were accepted.

Open `/api/readiness` and check that `authRateLimits` is `configured`.
