import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertDestructiveTarget,
  assertDisposableConnection,
  checkDestructiveTarget,
  databaseTestsEnabled,
  isDestructivePrismaCommand,
} from "../lib/safety/database-target";

// Synthetic identities only: no real project ref, host or credential appears here.
const LOCAL = "postgresql://postgres:pw@127.0.0.1:55432/alfa_cabelos_ci";
const FAKE_PROD_REF = "aaaaaaaaaaaaaaaaaaaa";
const FAKE_HOMOLOG_REF = "bbbbbbbbbbbbbbbbbbbb";
const POOLER = (ref: string) => `postgresql://postgres.${ref}:pw@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`;
const DIRECT = (ref: string) => `postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres`;
const ok = { DATABASE_URL: LOCAL, DIRECT_URL: LOCAL, APP_ENV: "test", ALLOW_DESTRUCTIVE_TESTS: "true" } as unknown as NodeJS.ProcessEnv;
const env = (overrides: Record<string, string | undefined>) => ({ ...ok, ...overrides }) as NodeJS.ProcessEnv;

test("a disposable local database with explicit consent is accepted", () => {
  const result = checkDestructiveTarget(ok);
  assert.equal(result.allowed, true, result.reasons.join("; "));
  assert.equal(result.database, "alfa_cabelos_ci");
});

const blocked: Array<[string, NodeJS.ProcessEnv]> = [
  ["production pooler", env({ DATABASE_URL: POOLER(FAKE_PROD_REF), DIRECT_URL: DIRECT(FAKE_PROD_REF) })],
  ["homologation pooler", env({ DATABASE_URL: POOLER(FAKE_HOMOLOG_REF), DIRECT_URL: DIRECT(FAKE_HOMOLOG_REF) })],
  ["only DIRECT_URL points to production", env({ DIRECT_URL: DIRECT(FAKE_PROD_REF) })],
  ["Supabase pooler user tunnelled to loopback", env({ DATABASE_URL: `postgresql://postgres.${FAKE_PROD_REF}:pw@127.0.0.1:6543/alfa_ci`, DIRECT_URL: undefined })],
  ["remote host whose password contains 'localhost'", env({ DATABASE_URL: "postgresql://u:localhost@10.0.0.5:5432/alfa_ci", DIRECT_URL: undefined })],
  ["loopback but a non-disposable database name", env({ DATABASE_URL: "postgresql://postgres:x@localhost:5432/alfa_cabelos", DIRECT_URL: undefined })],
  ["loopback 'homolog' database (persistent, not disposable)", env({ DATABASE_URL: "postgresql://postgres:x@localhost:5432/alfa_homolog", DIRECT_URL: undefined })],
  ["consent flag missing", env({ ALLOW_DESTRUCTIVE_TESTS: undefined })],
  ["consent flag not exactly 'true'", env({ ALLOW_DESTRUCTIVE_TESTS: "1" })],
  ["APP_ENV production", env({ APP_ENV: "production" })],
  ["APP_ENV homologation", env({ APP_ENV: "homologation" })],
  ["URL carries the configured production ref", env({ PRODUCTION_SUPABASE_PROJECT_REF: "alfa_cabelos_ci" })],
  ["DATABASE_URL and DIRECT_URL disagree", env({ DIRECT_URL: "postgresql://postgres:x@127.0.0.1:55432/other_ci" })],
  ["no database URL", env({ DATABASE_URL: undefined, DIRECT_URL: undefined })],
  ["unparseable URL", env({ DATABASE_URL: "not a url", DIRECT_URL: undefined })],
  ["non-Postgres scheme", env({ DATABASE_URL: "mysql://root:x@localhost:3306/app_ci", DIRECT_URL: undefined })],
];

for (const [name, target] of blocked) {
  test(`blocked: ${name}`, () => {
    assert.equal(checkDestructiveTarget(target).allowed, false);
    assert.throws(() => assertDestructiveTarget(target), /DESTRUCTIVE_TARGET_BLOCKED/);
  });
}

test("block messages never echo credentials", () => {
  const message = (() => {
    try { assertDestructiveTarget(env({ DATABASE_URL: POOLER(FAKE_PROD_REF), DIRECT_URL: undefined })); } catch (error) { return String(error); }
    return "";
  })();
  assert.match(message, /DESTRUCTIVE_TARGET_BLOCKED/);
  assert.doesNotMatch(message, /:pw@|postgresql:\/\//);
});

const fakeClient = (rows: unknown[] | Error) => ({
  $queryRawUnsafe: async <T>() => { if (rows instanceof Error) throw rows; return rows as T; },
});

test("live connection must report the expected database and no Supabase roles", async () => {
  await assertDisposableConnection(fakeClient([{ database: "alfa_cabelos_ci", managed: false }]), ok);
  await assert.rejects(assertDisposableConnection(fakeClient([{ database: "postgres", managed: false }]), ok), /outro banco/);
  await assert.rejects(assertDisposableConnection(fakeClient([{ database: "alfa_cabelos_ci", managed: true }]), ok), /Supabase/);
  await assert.rejects(assertDisposableConnection(fakeClient(new Error("connection refused")), ok), /não verificada/);
  await assert.rejects(assertDisposableConnection(fakeClient([]), ok), /outro banco/);
});

test("the live check never queries a target that fails the configuration check", async () => {
  let queried = false;
  const client = { $queryRawUnsafe: async <T>() => { queried = true; return [] as T; } };
  await assert.rejects(assertDisposableConnection(client, env({ DATABASE_URL: POOLER(FAKE_PROD_REF), DIRECT_URL: undefined })), /DESTRUCTIVE_TARGET_BLOCKED/);
  assert.equal(queried, false);
});

test("database tests: off unless asked; once asked, a wrong target throws instead of skipping", () => {
  assert.equal(databaseTestsEnabled(env({ RUN_DATABASE_TESTS: undefined, DATABASE_URL: POOLER(FAKE_PROD_REF) })), false);
  assert.equal(databaseTestsEnabled(env({ RUN_DATABASE_TESTS: "true" })), true);
  assert.throws(() => databaseTestsEnabled(env({ RUN_DATABASE_TESTS: "true", DATABASE_URL: POOLER(FAKE_HOMOLOG_REF) })), /DESTRUCTIVE_TARGET_BLOCKED/);
});

test("Prisma CLI: destructive commands are recognised, deploy/status/generate are not", () => {
  for (const argv of [["migrate", "dev"], ["migrate", "reset", "--force"], ["db", "push"], ["db", "push", "--force-reset"], ["db", "seed"], ["db", "execute", "--file", "x.sql"]]) {
    assert.equal(isDestructivePrismaCommand(argv), true, argv.join(" "));
  }
  for (const argv of [["migrate", "deploy"], ["migrate", "status"], ["generate"], ["migrate", "diff", "--from-url", "x"], ["validate"]]) {
    assert.equal(isDestructivePrismaCommand(argv), false, argv.join(" "));
  }
});

// Every repository file that deletes data outside the application must pass through a guard first.
const GUARDS = /assertDisposableConnection|assertDestructiveTarget|assertSafeTestEnvironment|databaseTestsEnabled/;
// A model delete (`prisma.client.deleteMany(`, `tx.booking.delete(`) or destructive SQL inside a string.
const DESTRUCTIVE = /\b\w+\.\w+\.(?:delete|deleteMany)\(|["'`]\s*(?:TRUNCATE|DROP\s+(?:TABLE|SCHEMA|DATABASE))\b|\bDELETE\s+FROM\b/i;
// The protection definition and its homologation installer (which only issues `DELETE ... WHERE false`
// to prove the trigger, behind its own homologation identity checks) are the deliberate exceptions.
const EXEMPT = new Set(["tests/destructive-target.test.ts", "scripts/client-delete-protection.ts", "scripts/homolog-protect-clients.ts"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(?:ts|mts|cts|mjs|js)$/.test(name) ? [path.replace(/\\/g, "/")] : [];
  });
}

test("every destructive script, seed and test is guarded", () => {
  const unguarded = ["tests", "scripts", "prisma"].flatMap(sourceFiles)
    .filter((file) => !EXEMPT.has(file))
    .filter((file) => DESTRUCTIVE.test(readFileSync(file, "utf8")) && !GUARDS.test(readFileSync(file, "utf8")));
  assert.deepEqual(unguarded, []);
});

test("E2E specs that delete data are covered by a guarded global setup", () => {
  const config = readFileSync("playwright.config.ts", "utf8");
  assert.match(config, /globalSetup:\s*"\.\/e2e\/global-setup\.ts"/);
  const setup = readFileSync("e2e/global-setup.ts", "utf8");
  const guardAt = setup.indexOf("assertDisposableConnection(");
  assert.ok(guardAt > 0, "global setup must prove the target before anything else");
  assert.ok(guardAt < setup.indexOf("fetch("), "the guard must run before the warm-up requests");
});

test("Prisma config refuses destructive CLI commands on unproven targets", () => {
  const config = readFileSync("prisma.config.ts", "utf8");
  assert.match(config, /isDestructivePrismaCommand\(process\.argv\.slice\(2\)\)\)\s*assertDestructiveTarget\(\)/);
});
