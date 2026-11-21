# Evolution API image with the `<status>` ack fix

Recipe of the image certified for ALFA CABELOS (`EVOLUTION STABLE — 24H VERIFIED`, 2026-11-21) and running
on the MI7ANDA VPS since 2026-11-18 19:05 UTC:

| | |
|---|---|
| Image | `local/evolution-api:2.3.7-baileys-rc14-sec1-statusack` (image id `sha256:49a05283f24888d2…`) |
| Rollback | `local/evolution-api:2.3.7-baileys-rc14-sec1` (`sha256:9a8e3eab…`) |
| Upstream | `EvolutionAPI/evolution-api` tag `2.3.7`, commit `cd800f2976e1e5b682fbf86a01ee4d85ae61f370` |
| Node base | `node@sha256:682368d8253e0c3364b803956085c456a612d738bd635926d73fa24db3ce53d7` |
| Baileys | `7.0.0-rc14`; `lib/Socket/messages-recv.js` sha256 `850445e6…bfd710` before, `a6e87906…4732c60b6` after the patch |

## Why

WhatsApp delivers some contacts' Status updates as top-level `<status>` stanzas. Baileys rc14 registers no
handler and never acks them; the server ends the stream about 50 minutes later
(`stream:error` → `ack class="status"`) and holds back inbound messages while the socket still reports
`open` (WhiskeySockets/Baileys#2858, EvolutionAPI/evolution-api#2778). The patch acks them without decoding,
in order, never throwing (same approach as Baileys PR #2866/#2883 and Evolution PR #2785).

## Files

| File | sha256 | Role |
|---|---|---|
| `evolution-2.3.7-rc14-sec1-statusack.patch` | `c6832ce0672f10d44a5f633bc20c6e74f0c74ab21b9ecac1fe6703e9773b4a2f` | Diff against `cd800f29`: `Dockerfile` (pinned base, patch step), `package.json` (`baileys` 7.0.0-rc14; `overrides` `proxy-addr@2.0.8`, `fast-xml-parser@5.12.1`), `package-lock.json` |
| `baileys-status-ack.mjs` | `c2dac821393072bae1183523e2ae6cfc99f5d9fe57b2e6e70ffea1b24733c146` | Build-time patch; fails the build unless the version, the file hash and every anchor match |
| `status-ack.test.mjs` | `4e100ff7bce99982d40269fd854ed3cf8ae93e872f343bf120f3c665d4aa9676` | Isolated test (no network, synthetic credentials): 7/7 with the patch, 1/7 without |

No secrets: the patch only touches build files; the words matching "token" are npm package names.

## Rebuild (any Docker host)

```sh
git clone https://github.com/EvolutionAPI/evolution-api.git evolution && cd evolution
git checkout cd800f2976e1e5b682fbf86a01ee4d85ae61f370
git apply --check <repo>/deploy/evolution/statusack/evolution-2.3.7-rc14-sec1-statusack.patch
git apply <repo>/deploy/evolution/statusack/evolution-2.3.7-rc14-sec1-statusack.patch
mkdir -p Docker/patches
cp <repo>/deploy/evolution/statusack/{baileys-status-ack.mjs,status-ack.test.mjs} Docker/patches/
docker build -t local/evolution-api:2.3.7-baileys-rc14-sec1-statusack .   # the patch step prints the hash change
# the test resolves `baileys` from the image, so it must sit inside /evolution
docker run --rm --network none -w /evolution --entrypoint node \
  -v "$PWD/Docker/patches/status-ack.test.mjs:/evolution/status-ack.test.mjs:ro" \
  local/evolution-api:2.3.7-baileys-rc14-sec1-statusack status-ack.test.mjs   # RESULT 7/7
```

A rebuilt image gets a new image id (layer timestamps); verify it by the patched file hash and the 7/7 test,
not by the id. The exact certified binary is in the `docker save` archives (VPS `/root/backups/evolution-images/`
and the operator workstation), verified with `SHA256SUMS`.

## Operations

- Swarm service `evolotion_evolution_v2`, stack file `/opt/stacks/automation/evolution/stack.yml` (line 6 holds
  the image and the rollback tag). Never logout, re-pair or upgrade without a separate plan.
- Rollback image pins: `docker ps -a --filter label=mi7anda.purpose=rollback-image-pin` (never-started
  containers that keep the images from the daily `docker image prune -af`).
- Signature that the fix is needed or regressed: `stream errored out` with `reasonNode` `class: "status"`.
- Retire this recipe when an official Evolution release ships Baileys with a `CB:status` handler; the patch
  script then fails the build on purpose (version or hash mismatch).
