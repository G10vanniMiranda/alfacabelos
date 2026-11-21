// Installs (idempotently) the client delete protection on the persistent homologation database and
// proves it works without touching any row. Run with an explicit env file, never the implicit `.env`:
//   HOMOLOGATION_TARGET_CONFIRMED=true npx tsx --env-file=<homologation env> scripts/homolog-protect-clients.ts
import { PrismaClient } from "@prisma/client";
import {
  CLIENT_DELETE_PROTECTION_MARKER,
  CLIENT_DELETE_PROTECTION_SQL,
  CLIENT_DELETE_PROTECTION_STATUS_SQL,
} from "./client-delete-protection";

function fail(code: string): never {
  console.error(`HOMOLOG_PROTECT_BLOCKED ${code}`);
  process.exit(1);
}

const env = process.env;
const ref = env.SUPABASE_PROJECT_REF?.trim().toLowerCase();
const productionRef = env.PRODUCTION_SUPABASE_PROJECT_REF?.trim().toLowerCase();
const urls = [env.DATABASE_URL, env.DIRECT_URL].filter((value): value is string => Boolean(value));
if (env.APP_ENV?.trim().toLowerCase() !== "homologation") fail("app_env_not_homologation");
if (env.HOMOLOGATION_TARGET_CONFIRMED !== "true") fail("target_not_confirmed");
if (!ref || !productionRef) fail("project_refs_missing");
if (ref === productionRef) fail("homologation_ref_equals_production");
if (!urls.length || urls.some((url) => !url.toLowerCase().includes(ref))) fail("url_not_bound_to_homologation_ref");
if (urls.some((url) => url.toLowerCase().includes(productionRef))) fail("url_mentions_production_ref");

const prisma = new PrismaClient();

async function main() {
  for (const statement of CLIENT_DELETE_PROTECTION_SQL) await prisma.$executeRawUnsafe(statement);
  const [{ triggers }] = await prisma.$queryRawUnsafe<Array<{ triggers: number }>>(CLIENT_DELETE_PROTECTION_STATUS_SQL);
  if (triggers !== 2) fail(`triggers_installed_${triggers}`);

  // `WHERE false` touches no row; a statement-level trigger still has to refuse it.
  const blocked = await prisma.$executeRawUnsafe(`DELETE FROM public."Client" WHERE false`).then(() => false, (error: unknown) =>
    String(error instanceof Error ? error.message : error).includes(CLIENT_DELETE_PROTECTION_MARKER));
  if (!blocked) fail("delete_not_blocked");

  const optIn = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL alfa.allow_client_delete = 'on'`),
    prisma.$executeRawUnsafe(`DELETE FROM public."Client" WHERE false`),
  ]).then(() => true, () => false);
  if (!optIn) fail("opt_in_path_broken");

  const [{ clients }] = await prisma.$queryRawUnsafe<Array<{ clients: number }>>(`select count(*)::int as clients from public."Client"`);
  console.log(`HOMOLOG_PROTECT_PASS triggers=${triggers} delete_blocked=true opt_in_ok=true clients=${clients}`);
}

main()
  .catch((error: unknown) => {
    // Codes only: driver messages could carry connection details.
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "unknown";
    console.error(`HOMOLOG_PROTECT_FAILED code=${code}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
