import "dotenv/config";
import { defineConfig } from "prisma/config";
import { assertDestructiveTarget, isDestructivePrismaCommand } from "./lib/safety/database-target";

// `migrate dev/reset`, `db push/seed/execute` can drop or rewrite data: disposable local databases only.
if (isDestructivePrismaCommand(process.argv.slice(2))) assertDestructiveTarget();

const directUrl = process.env.DIRECT_URL;

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  ...(directUrl ? { datasource: { url: directUrl } } : {}),
});
