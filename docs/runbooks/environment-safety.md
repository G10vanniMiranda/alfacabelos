# Environment safety: credentials, destructive tooling and persistent data

Origin: on 2026-11-18 a test-fixture teardown deleted the operator's persistent homologation account, and a
working checkout had production credentials in its default `.env`. These rules make both impossible by
construction, not by memory.

## 1. Where environment variables come from (implicit loading)

| Tool | Loads implicitly |
|---|---|
| `next dev` / `next build` / `next start` | `.env`, `.env.local`, `.env.<mode>`, `.env.<mode>.local` in the project root |
| Prisma CLI | `prisma.config.ts` imports `dotenv/config` → `.env` in the current directory |
| Scripts (`tsx scripts/*.ts`) | `import "dotenv/config"` → `.env` in the current directory |
| `prisma/seed.ts`, integration tests, Playwright specs | process environment (plus whatever the parent loaded) |
| Playwright `webServer` | `next dev`, so the Next.js files above |
| GitHub Actions | workflow `env` only: disposable service database `alfa_cabelos_ci` |
| Homologation tools (`homolog-migrate`, `homolog-seed`) | an explicit file path, validated before use |

**Rule:** no file named `.env*` inside any checkout or worktree may hold production credentials.

## 2. Production credentials

- Kept outside every repository: `%USERPROFILE%\.alfa-secrets\alfa-production.env` (ACL: owner only), plus an
  encrypted copy in `%USERPROFILE%\.alfa-backups\alfa-production-env-<UTC>.env.gpg` (AES-256, same passphrase
  file as the database backups). Never commit, print or paste them.
- The running production application reads its own configuration (VPS `app.env` or the hosting provider);
  this file is only for authorized operator commands.

Authorized production operation (GO recorded first), from a clean checkout of the release SHA, in a terminal
used only for this and closed afterwards:

```sh
SECRETS="$USERPROFILE/.alfa-secrets/alfa-production.env"
node --env-file="$SECRETS" node_modules/prisma/build/index.js migrate status   # read-only
node --env-file="$SECRETS" node_modules/prisma/build/index.js migrate deploy   # only with the GO
npx tsx --env-file="$SECRETS" scripts/<script>.ts                                # only scripts the GO names
```

`--env-file` loads the file for that one process; nothing is exported to the shell. Destructive commands
(`migrate dev/reset`, `db push/seed/execute`, the seed, tests, fixtures) refuse this target anyway (section 3).

## 3. Destructive tooling: disposable databases only

`lib/safety/database-target.ts` decides, fail closed, before the first write:

- every database URL must be loopback (`localhost`, `127.0.0.1`, `::1`), with a disposable database name
  (`ci`, `test`, `e2e`, `qa`, `ephemeral`, `disposable`), the same database in `DATABASE_URL` and `DIRECT_URL`;
- no Supabase host or pooler user (`postgres.<project-ref>`), no `PRODUCTION_SUPABASE_PROJECT_REF` in the URL;
- `APP_ENV` is not `production`, `homologation` or `staging`, and `ALLOW_DESTRUCTIVE_TESTS=true`;
- on the live connection: `current_database()` equals the configured name and no Supabase managed role exists.

Wired into: `prisma.config.ts` (destructive Prisma CLI commands), `prisma/seed.ts`, `e2e/global-setup.ts`
(before any spec), every `tests/*.integration.test.ts` (`RUN_DATABASE_TESTS=true` with a wrong target now
fails instead of skipping), `scripts/test-api-concurrency.ts`, `validate-production.ts --write-tests`,
`phase5-performance.ts`, `cleanup-phase5-fixtures.ts`. `tests/destructive-target.test.ts` proves the blocks and
fails CI if a new script, seed or test deletes data without one of these guards.

Consequence: the browser suite no longer runs against homologation (it writes fixtures). Use the disposable
database locally or in CI; check homologation with read-only smoke tests and manual canaries.

## 4. Three kinds of data

| Data | Lives in | Protection |
|---|---|---|
| Real clients | production Supabase | credentials isolated (section 2); destructive tooling refuses Supabase (section 3); the app never deletes clients |
| Persistent homologation data (e.g. `Operador Canary`, phone final 0459, used for real WhatsApp canaries) | homologation Supabase | section 3, plus a database trigger: any `DELETE`/`TRUNCATE` on `"Client"` fails unless the transaction runs `SET LOCAL alfa.allow_client_delete = 'on'` |
| Test fixtures | disposable local/CI databases only | names marked `[QA]`, `Cliente QA <run>`, `API … <run>`; teardowns delete by the ids created in the same run |

The trigger is defined once in `scripts/client-delete-protection.ts`, proven in
`tests/client-delete-protection.integration.test.ts`, and installed idempotently on homologation with:

```sh
HOMOLOGATION_TARGET_CONFIRMED=true npx tsx --env-file=<homologation env file> scripts/homolog-protect-clients.ts
# HOMOLOG_PROTECT_PASS triggers=2 delete_blocked=true opt_in_ok=true clients=<n>
```

Re-run it after any homologation restore. Applying the same trigger to production is a go-live decision
(it would ship as a migration).
