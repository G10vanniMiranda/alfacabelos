// Isolated test of top-level <status> acking in the bundled Baileys. Synthetic credentials, no network:
// the WebSocket is replaced by a capture stub, frames are decoded back into binary nodes.
// Usage (inside the image, --network none): node status-ack.test.mjs
import assert from "node:assert/strict";
import pino from "pino";
import * as B from "baileys";

const makeWASocket = B.default?.default ?? B.default ?? B.makeWASocket;
const { initAuthCreds, decodeBinaryNode } = B;

function makeSocket() {
  const logs = [];
  const logger = pino({ level: "debug" }, { write: (line) => { try { logs.push(JSON.parse(line)); } catch { /* ignore */ } } });
  const creds = initAuthCreds();
  creds.me = { id: "100000000000:1@s.whatsapp.net", lid: "200000000000000:1@lid", name: "test" };
  const keys = { get: async () => ({}), set: async () => {}, transaction: async (fn) => fn(), isInTransaction: () => false };
  const sock = makeWASocket({
    auth: { creds, keys }, logger, waWebSocketUrl: "ws://127.0.0.1:9", printQRInTerminal: false,
    markOnlineOnConnect: false, connectTimeoutMs: 2_000, keepAliveIntervalMs: 3_600_000,
    shouldIgnoreJid: () => false, fireInitQueries: false, syncFullHistory: false,
  });
  const frames = [];
  let failSends = 0;
  sock.ws.socket = {
    readyState: 1, OPEN: 1,
    send: (data, cb) => { if (failSends > 0) { failSends -= 1; cb?.(new Error("simulated send failure")); return; } frames.push(Buffer.from(data)); cb?.(); },
    close: () => {}, terminate: () => {}, removeAllListeners: () => {}, on: () => {}, once: () => {}, off: () => {},
  };
  Object.defineProperty(sock.ws, "isOpen", { get: () => true, configurable: true });
  return { sock, logs, frames, failNextSends: (n) => { failSends = n; } };
}

async function decodeFrames(frames) {
  const nodes = [];
  for (const frame of frames) {
    // First frame carries the noise intro header; every frame has a 3-byte length prefix.
    for (const skip of [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40]) {
      if (frame.length < skip + 3) break;
      const len = (frame[skip] << 16) | (frame[skip + 1] << 8) | frame[skip + 2];
      if (skip + 3 + len !== frame.length) continue;
      try { nodes.push(await decodeBinaryNode(frame.subarray(skip + 3))); break; } catch { /* try next offset */ }
    }
  }
  return nodes;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
const status = (id, extra = {}) => ({ tag: "status", attrs: { id, from: "300000000000@s.whatsapp.net", type: "media", t: "1795000000", ...extra }, content: [] });
const results = [];
const check = async (name, fn) => { try { await fn(); results.push(["PASS", name]); } catch (error) { results.push(["FAIL", name, String(error.message).split("\n")[0]]); } };

const { sock, logs, frames, failNextSends } = makeSocket();
const acks = async (cls) => (await decodeFrames(frames)).filter((n) => n.tag === "ack" && (!cls || n.attrs.class === cls));

await check("1. online <status> gets one ack class=status with id/to/type and no error", async () => {
  sock.ws.emit("CB:status", status("S1"));
  await settle();
  const a = await acks("status");
  assert.equal(a.length, 1);
  assert.deepEqual({ id: a[0].attrs.id, to: a[0].attrs.to, type: a[0].attrs.type, error: a[0].attrs.error }, { id: "S1", to: "300000000000@s.whatsapp.net", type: "media", error: undefined });
});
await check("2. participant and recipient are preserved", async () => {
  sock.ws.emit("CB:status", status("S2", { participant: "400000000000@s.whatsapp.net", recipient: "100000000000@s.whatsapp.net", type: "text" }));
  await settle();
  const a = (await acks("status")).find((n) => n.attrs.id === "S2");
  assert.ok(a);
  assert.equal(a.attrs.participant, "400000000000@s.whatsapp.net");
  assert.equal(a.attrs.recipient, "100000000000@s.whatsapp.net");
  assert.equal(a.attrs.type, "text");
});
await check("3+4. offline statuses in sequence are each acked once, in order", async () => {
  for (const id of ["O1", "O2", "O3", "O4", "O5"]) sock.ws.emit("CB:status", status(id, { offline: "1" }));
  await settle();
  const ids = (await acks("status")).map((n) => n.attrs.id).filter((id) => id.startsWith("O"));
  assert.deepEqual(ids, ["O1", "O2", "O3", "O4", "O5"]);
});
await check("5+6. a failing ack is reported, does not throw, and the offline queue continues", async () => {
  failNextSends(1);
  sock.ws.emit("CB:status", status("F1", { offline: "1" }));
  sock.ws.emit("CB:status", status("F2", { offline: "1" }));
  await settle();
  const ids = (await acks("status")).map((n) => n.attrs.id);
  assert.ok(!ids.includes("F1"));
  assert.ok(ids.includes("F2"));
  assert.ok(logs.some((l) => /acking status stanza/.test(JSON.stringify(l))), "failure must be logged");
});
await check("7+8. receipts and notifications after statuses are still processed (acked)", async () => {
  sock.ws.emit("CB:receipt", { tag: "receipt", attrs: { id: "R1", from: "300000000000@s.whatsapp.net", type: "read", t: "1795000001", offline: "1" }, content: [] });
  sock.ws.emit("CB:notification", { tag: "notification", attrs: { id: "N1", from: "s.whatsapp.net", type: "server_sync", t: "1795000002", offline: "1" }, content: [] });
  await settle();
  const all = await decodeFrames(frames);
  assert.ok(all.some((n) => n.tag === "ack" && n.attrs.class === "receipt" && n.attrs.id === "R1"), "receipt acked");
  assert.ok(all.some((n) => n.tag === "ack" && n.attrs.class === "notification" && n.attrs.id === "N1"), "notification acked");
});
await check("9. a redelivered status (same id) is acked again without error (idempotent for the server)", async () => {
  sock.ws.emit("CB:status", status("S1"));
  await settle();
  assert.equal((await acks("status")).filter((n) => n.attrs.id === "S1").length, 2);
});
await check("10. no status is ever NACKed", async () => {
  assert.ok((await acks("status")).every((n) => n.attrs.error === undefined));
});

for (const r of results) console.log(r.join(" | "));
console.log(`RESULT ${results.filter((r) => r[0] === "PASS").length}/${results.length}`);
process.exit(results.every((r) => r[0] === "PASS") ? 0 : 1);
