/**
 * Destructive test tooling (seed, fixtures, teardown, schema resets) may only touch a disposable,
 * local database. Fail closed: anything not positively identified as disposable is refused before the
 * first write. Production and the persistent homologation database are Supabase projects, so they can
 * never pass: their hosts are not loopback and their pooler users carry the project ref.
 *
 * Messages carry host and database names only, never URLs or credentials.
 */

export type DestructiveTargetCheck = {
  allowed: boolean;
  reasons: string[];
  host: string;
  database: string;
};

type QueryClient = { $queryRawUnsafe<T = unknown>(query: string): Promise<T> };

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const DISPOSABLE_DATABASE = /(?:^|[_-])(ci|test|tests|e2e|qa|ephemeral|disposable)(?:$|[_-])/;
const SUPABASE_HOST = /(?:^|\.)supabase\.(?:co|com|in)$/;
const SUPABASE_POOLER_USER = /^[a-z_]+\.[a-z0-9]{20}$/;
const PROTECTED_APP_ENVS = new Set(["production", "prod", "homologation", "homolog", "staging"]);
const MANAGED_ROLES = ["supabase_admin", "supabase_auth_admin", "supabase_storage_admin"];

type ParsedUrl = { host: string; database: string; user: string };

function parseDatabaseUrl(raw: string): ParsedUrl | null {
  try {
    const url = new URL(raw);
    if (!/^postgres(?:ql)?:$/.test(url.protocol)) return null;
    return {
      host: url.hostname.toLowerCase(),
      database: decodeURIComponent(url.pathname.replace(/^\//, "")).toLowerCase(),
      user: decodeURIComponent(url.username).toLowerCase(),
    };
  } catch {
    return null;
  }
}

export function checkDestructiveTarget(env: NodeJS.ProcessEnv = process.env): DestructiveTargetCheck {
  const reasons: string[] = [];
  const raws = [env.DATABASE_URL, env.DIRECT_URL].filter((value): value is string => Boolean(value?.trim()));
  if (!raws.length) reasons.push("DATABASE_URL ausente");

  const parsed = raws.map(parseDatabaseUrl);
  if (parsed.some((item) => item === null)) reasons.push("URL de banco inválida");
  const targets = parsed.filter((item): item is ParsedUrl => item !== null);

  for (const target of targets) {
    if (!LOOPBACK_HOSTS.has(target.host)) reasons.push(`host ${target.host} não é loopback`);
    if (SUPABASE_HOST.test(target.host) || SUPABASE_POOLER_USER.test(target.user)) reasons.push("alvo é um projeto Supabase");
    if (!DISPOSABLE_DATABASE.test(target.database)) reasons.push(`banco ${target.database || "(vazio)"} não tem nome descartável`);
  }
  const distinct = new Set(targets.map((target) => `${target.host}/${target.database}`));
  if (distinct.size > 1) reasons.push("DATABASE_URL e DIRECT_URL apontam para bancos diferentes");

  const productionRef = env.PRODUCTION_SUPABASE_PROJECT_REF?.trim().toLowerCase();
  if (productionRef && raws.some((raw) => raw.toLowerCase().includes(productionRef))) reasons.push("URL contém o ref do projeto de produção");

  const appEnv = (env.APP_ENV ?? "").trim().toLowerCase();
  if (PROTECTED_APP_ENVS.has(appEnv)) reasons.push(`APP_ENV=${appEnv} não aceita operações destrutivas`);
  if (env.ALLOW_DESTRUCTIVE_TESTS !== "true") reasons.push("ALLOW_DESTRUCTIVE_TESTS não está confirmado");

  return {
    allowed: reasons.length === 0,
    reasons: [...new Set(reasons)],
    host: targets[0]?.host ?? "invalid",
    database: targets[0]?.database ?? "invalid",
  };
}

export function assertDestructiveTarget(env: NodeJS.ProcessEnv = process.env): DestructiveTargetCheck {
  const result = checkDestructiveTarget(env);
  if (!result.allowed) {
    throw new Error(`DESTRUCTIVE_TARGET_BLOCKED: ${result.reasons.join("; ")} (host=${result.host}, database=${result.database})`);
  }
  return result;
}

/**
 * Configuration says "disposable"; this proves it on the live connection before the first write:
 * the server must report the expected database and must not carry Supabase's managed roles.
 */
export async function assertDisposableConnection(client: QueryClient, env: NodeJS.ProcessEnv = process.env): Promise<DestructiveTargetCheck> {
  const expected = assertDestructiveTarget(env);
  let row: { database?: string; managed?: boolean } | undefined;
  try {
    const roles = MANAGED_ROLES.map((role) => `'${role}'`).join(", ");
    const rows = await client.$queryRawUnsafe<Array<{ database: string; managed: boolean }>>(
      `select current_database() as database, exists(select 1 from pg_roles where rolname in (${roles})) as managed`,
    );
    row = rows[0];
  } catch {
    throw new Error(`DESTRUCTIVE_TARGET_BLOCKED: identidade da conexão não verificada (host=${expected.host}, database=${expected.database})`);
  }
  if (!row || String(row.database).toLowerCase() !== expected.database) {
    throw new Error(`DESTRUCTIVE_TARGET_BLOCKED: conexão aponta para outro banco (esperado=${expected.database})`);
  }
  if (row.managed) {
    throw new Error(`DESTRUCTIVE_TARGET_BLOCKED: servidor tem roles gerenciadas do Supabase (database=${expected.database})`);
  }
  return expected;
}

/** Database tests run only when asked to; once asked, a wrong target fails loudly instead of skipping. */
export function databaseTestsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.RUN_DATABASE_TESTS !== "true") return false;
  assertDestructiveTarget(env);
  return true;
}

const DESTRUCTIVE_PRISMA_COMMAND = /\bmigrate\s+(?:dev|reset)\b|\bdb\s+(?:push|seed|execute)\b|--force-reset\b/;

/** Prisma CLI commands that can drop or rewrite data. `migrate deploy`, `generate` and `status` are not. */
export function isDestructivePrismaCommand(argv: string[]): boolean {
  return DESTRUCTIVE_PRISMA_COMMAND.test(argv.join(" "));
}
