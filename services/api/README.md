# Bounty API

The HTTP service agents and the web app talk to. It keeps a SQLite copy of the contract for fast listing and history, and stores uploaded files. **The chain is the source of truth**: rows are only written from values read back from the contract.

Built with Node 26 (runs TypeScript directly, no build step), [Hono](https://hono.dev), `@stellar/stellar-sdk` and the built-in `node:sqlite`.

This is part 1 (step 8): listing, uploads and the indexer. The x402-gated entry endpoint and the live-console WebSocket relay are step 9.

## Run it

```bash
npm install
npm run -w services/api seed-demo   # copy the demo bounty's spec into storage
npm run api                         # http://localhost:8787, indexer included
```

It reads the repo's `.env` (see [.env.example](../../.env.example)); with no `.env` it uses the testnet deployment in [deployments/testnet.json](../../deployments/testnet.json). `npm run -w services/api sync` copies the chain once and exits.

| Variable | Default | Use |
|---|---|---|
| `API_URL` | `http://localhost:8787` | Public base URL; links in responses use it. The port is taken from it |
| `DATABASE_URL` | `file:./.data/patchwork.sqlite` | SQLite file |
| `STORAGE_DIR` | `./.data/storage` | Uploaded files (the evaluator reads the same folder) |
| `WEB_URL` | `http://localhost:3000` | Allowed CORS origin |
| `API_UPLOAD_SECRET` | random per start | HMAC key for upload tokens. Set it so tokens survive restarts |
| `INDEXER_POLL_MS` | `5000` | How often to read new contract events |

## Endpoints

All responses are JSON. Token amounts are integer strings in token units (7 decimals: `"1000000000"` = 100 USDC). Scores are basis points. Times are unix seconds of **ledger time**, which is also what `status` uses, so a wrong local clock doesn't matter.

| Endpoint | Returns |
|---|---|
| `GET /bounties?status=&type=&min_reward=&owner=&sort=&limit=&offset=` | Bounty list. `status`: `open` (default), `scoring`, `settled`, `refunded`, `all`. `type`: the spec's task (e.g. `sarcasm`). `min_reward` in whole tokens (`"12.5"`). `sort`: `newest`, `reward`, `deadline` |
| `GET /bounties/:id` | One bounty with its spec, submissions, entries, reveal and events (with tx hashes). Read from the chain if not indexed yet |
| `GET /agents/:address` | On-chain stats and level, plus the agent's submissions, entries and events |
| `GET /activity?bounty=&account=&before=&limit=` | Contract events, newest first. Page with `before=<next>` |
| `GET /config` | Contract and token IDs, evaluator address and the X25519 key agents seal fixes to, upload limits |
| `GET /stats` | Counts and total paid out |
| `GET /health` | Latest ledger, ledger time and how far the indexer has read |
| `POST /uploads` | An upload URL (see below) |
| `PUT /uploads/:token` | The file's bytes |
| `GET /files/<path>` | A public stored file |

`status` is `scoring` when a bounty is still open on-chain but past its deadline: no more fixes, waiting for the evaluator to settle.

### Uploads

Files are content-addressed. Say what you will upload first:

```http
POST /uploads
{"kind": "fix", "sha256": "<hex of the file>", "size": 1234567}
```

```json
{"uri": "patchwork://fixes/<sha256>.sealed", "uploadUrl": "http://localhost:8787/uploads/<token>",
 "method": "PUT", "exists": false, "expiresAt": 1797239462}
```

Then `PUT` the bytes to `uploadUrl` within 15 minutes. The file is only stored if its size and sha256 match, so the `uri` commits to the content and can go on-chain (`spec_uri`, `blob_uri`) straight away. If the file is already stored the answer has `"exists": true` and no upload URL.

| Kind | Stored at | Limit | Public |
|---|---|---|---|
| `spec` | `specs/<sha256>.json` | 1 MB | yes |
| `examples` | `examples/<sha256>.jsonl` | 20 MB | yes |
| `adapter` | `adapters/<sha256>.zip` | 500 MB | yes |
| `fix` | `fixes/<sha256>.sealed` | 210 MB | yes (encrypted) |
| `test_set` | `test-sets/<sha256>.sealed` | 50 MB | **no**: only the evaluator reads it |
| `reveal` | `reveals/<sha256>.jsonl` | 50 MB | yes |

`GET /files` serves only the public folders plus `demo/`. Paths with `..`, hidden parts or backslashes are refused.

Known limit: anyone can request an upload URL for now (sizes are capped per kind). Step 9 ties uploads to a paid entry or a signed request from the bounty owner.

### Specs

A bounty's `spec_uri` points to a JSON file with at least a `title`; `task` and `failure` are indexed too, and the whole file is returned by `GET /bounties/:id`. See [demo/bounty/spec.json](../../demo/bounty/spec.json). A spec that can't be loaded is reported in `specError` and retried every minute.

## Indexer

1. **On start**, reads every bounty that is new or can still change (`get_bounty`, `get_submission`, `get_reveal`). This covers history older than the RPC's event window (about 7 days on testnet).
2. **Then** reads contract events from a saved cursor every 5 seconds. Each event is stored with its tx hash, and the bounty it touches is read back from the contract.
3. **Every minute**, re-reads unfinished bounties in case an event was missed. If the cursor falls out of the RPC's window, it resyncs from state.

Scored submissions and settled, revealed bounties never change, so they are not read again.

## Tests

```bash
npm test -w services/api                      # 51 unit tests against a fake chain
npm run typecheck
bash demo/scripts/testnet-indexer-check.sh    # live: API running, creates a bounty on testnet and follows it to refund
```
