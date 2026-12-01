// Build-time patch for baileys@7.0.0-rc14: ack top-level <status> stanzas.
//
// WhatsApp now delivers some contacts' Status updates as top-level <status> stanzas. rc14 registers
// no handler for them, so they are never acked; the server ends the stream ~50 min later with
// stream:error -> ack class="status", redelivers the same status on reconnect, and inbound traffic
// stalls while the socket still reports "open" (WhiskeySockets/Baileys#2858, Evolution#2778).
// Same approach as Baileys PR #2866/#2883 and Evolution PR #2785: ack without decoding (as whatsmeow
// does), route through processNode so offline statuses are acked in order, never throw.
//
// Fails the build unless the version, the file hash and every anchor match exactly.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const PKG = "node_modules/baileys/package.json";
const FILE = "node_modules/baileys/lib/Socket/messages-recv.js";
const EXPECTED_VERSION = "7.0.0-rc14";
const EXPECTED_SHA256 = "850445e6f9e076b1beb98034cbc5cf79562dfda26a44f5a874a84e3609bfd710";

const fail = (message) => { console.error(`baileys-status-ack: ${message}`); process.exit(1); };
const sha = (text) => createHash("sha256").update(text).digest("hex");

const version = JSON.parse(readFileSync(PKG, "utf8")).version;
if (version !== EXPECTED_VERSION) fail(`expected baileys ${EXPECTED_VERSION}, found ${version}`);
const original = readFileSync(FILE, "utf8");
if (sha(original) !== EXPECTED_SHA256) fail(`unexpected ${FILE} sha256 ${sha(original)}`);
if (original.includes("CB:status") || original.includes("handleStatus")) fail("status handler already present");

const edits = [
  {
    anchor: "    const offlineNodeProcessor = makeOfflineNodeProcessor(new Map([\n",
    replacement:
      "    // Top-level <status> stanzas must be acked, or the server ends the stream about 50 min later\n" +
      "    // (ack class=\"status\") and holds back inbound traffic. Acked without decoding, never throws.\n" +
      "    const handleStatus = async (node) => {\n" +
      "        try {\n" +
      "            await sendMessageAck(node);\n" +
      "        }\n" +
      "        catch (error) {\n" +
      "            onUnexpectedError(error, 'acking status stanza');\n" +
      "        }\n" +
      "    };\n" +
      "    const offlineNodeProcessor = makeOfflineNodeProcessor(new Map([\n",
  },
  {
    anchor: "        ['notification', handleNotification]\n    ]), {\n",
    replacement: "        ['notification', handleNotification],\n        ['status', handleStatus]\n    ]), {\n",
  },
  {
    anchor: "    ws.on('CB:ack,class:message', (node) => {\n",
    replacement:
      "    ws.on('CB:status', (node) => {\n" +
      "        processNode('status', node, 'acking status stanza', handleStatus)\n" +
      "            .catch(error => onUnexpectedError(error, 'acking status stanza'));\n" +
      "    });\n" +
      "    ws.on('CB:ack,class:message', (node) => {\n",
  },
];

let patched = original;
for (const { anchor, replacement } of edits) {
  const count = patched.split(anchor).length - 1;
  if (count !== 1) fail(`anchor must appear exactly once, found ${count}: ${JSON.stringify(anchor.slice(0, 60))}`);
  patched = patched.replace(anchor, replacement);
}
writeFileSync(FILE, patched);
try {
  execFileSync(process.execPath, ["--check", FILE], { stdio: "pipe" });
} catch (error) {
  writeFileSync(FILE, original);
  fail(`patched file does not parse; restored original (${String(error.stderr ?? error).slice(0, 200)})`);
}
console.log(`baileys-status-ack: patched ${FILE} ${EXPECTED_SHA256.slice(0, 12)} -> ${sha(patched).slice(0, 12)}`);
