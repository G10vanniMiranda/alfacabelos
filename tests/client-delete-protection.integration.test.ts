import assert from "node:assert/strict";
import test from "node:test";
import { prisma } from "../lib/prisma";
import { databaseTestsEnabled } from "../lib/safety/database-target";
import {
  CLIENT_DELETE_PROTECTION_MARKER,
  CLIENT_DELETE_PROTECTION_REMOVE_SQL,
  CLIENT_DELETE_PROTECTION_SQL,
  CLIENT_DELETE_PROTECTION_STATUS_SQL,
} from "../scripts/client-delete-protection";

// Disposable local database only. The protection is installed and removed inside the test, so the
// other suites (which delete their own fixtures) never see it.
const disposable = databaseTestsEnabled();

async function rejectsWithMarker(run: () => Promise<unknown>) {
  await assert.rejects(run, (error: unknown) => String(error instanceof Error ? error.message : error).includes(CLIENT_DELETE_PROTECTION_MARKER));
}

test("persistent clients: DELETE and TRUNCATE are refused unless the transaction opts in", { skip: !disposable }, async () => {
  const phone = `20${String(Date.now()).slice(-9)}`;
  const client = await prisma.client.create({ data: { name: "[QA] Conta persistente", phone, phoneNormalized: phone, hasPassword: false, status: "PENDING", createdBy: "BARBER" } });
  try {
    for (const statement of CLIENT_DELETE_PROTECTION_SQL) await prisma.$executeRawUnsafe(statement);
    for (const statement of CLIENT_DELETE_PROTECTION_SQL) await prisma.$executeRawUnsafe(statement); // idempotent
    const [{ triggers }] = await prisma.$queryRawUnsafe<Array<{ triggers: number }>>(CLIENT_DELETE_PROTECTION_STATUS_SQL);
    assert.equal(triggers, 2);

    // The path of the 2026-11-18 incident: an ORM teardown deleting a client by id.
    await rejectsWithMarker(() => prisma.client.deleteMany({ where: { id: client.id } }));
    await rejectsWithMarker(() => prisma.client.delete({ where: { id: client.id } }));
    await rejectsWithMarker(() => prisma.$executeRawUnsafe(`DELETE FROM public."Client" WHERE false`));
    await rejectsWithMarker(() => prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`TRUNCATE public."Client" CASCADE`);
    }));
    assert.ok(await prisma.client.findUnique({ where: { id: client.id } }), "the protected client is still there");

    // The opt-in ends with its transaction: a later delete is refused again.
    await prisma.$transaction([prisma.$executeRawUnsafe(`SET LOCAL alfa.allow_client_delete = 'on'`)]);
    await rejectsWithMarker(() => prisma.client.deleteMany({ where: { id: client.id } }));

    // Explicit, transaction-scoped opt-in still works.
    const [, removed] = await prisma.$transaction([
      prisma.$executeRawUnsafe(`SET LOCAL alfa.allow_client_delete = 'on'`),
      prisma.client.deleteMany({ where: { id: client.id } }),
    ]);
    assert.equal(removed.count, 1);
  } finally {
    for (const statement of CLIENT_DELETE_PROTECTION_REMOVE_SQL) await prisma.$executeRawUnsafe(statement);
    await prisma.client.deleteMany({ where: { id: client.id } });
  }
});
