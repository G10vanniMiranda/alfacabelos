import "dotenv/config";
import { pathToFileURL } from "node:url";
import { assertDestructiveTarget, checkDestructiveTarget } from "@/lib/safety/database-target";

// Kept for the existing scripts and `npm run environment:guard`; the rules live in lib/safety.
export type TestEnvironmentClassification = {
  safe: boolean;
  environment: string;
  host: string;
  database: string;
  reasons: string[];
};

export function classifyTestEnvironment(env: NodeJS.ProcessEnv = process.env): TestEnvironmentClassification {
  const result = checkDestructiveTarget(env);
  const environment = (env.APP_ENV || env.VERCEL_ENV || env.NODE_ENV || "unknown").toLowerCase();
  return { safe: result.allowed, environment, host: result.host, database: result.database, reasons: result.reasons };
}

export function assertSafeTestEnvironment(env: NodeJS.ProcessEnv = process.env): TestEnvironmentClassification {
  assertDestructiveTarget(env);
  return classifyTestEnvironment(env);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = assertSafeTestEnvironment();
    console.log(`SAFE_TEST_ENV environment=${result.environment} host=${result.host} database=${result.database}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "DESTRUCTIVE_TARGET_BLOCKED");
    process.exitCode = 1;
  }
}
