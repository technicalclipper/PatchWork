# Services

- `api/`: bounty API (TypeScript). Listing, x402-gated entry, uploads, contract event indexer and the live-console WebSocket relay. Steps 8 and 9.
- `evaluator/`: scoring service (Python). Decrypts sealed fixes, scores them on the hidden test set, runs the regression check, posts scores and settles bounties. Steps 6 and 7.

See [docs/PLAN.md](../docs/PLAN.md#7-system-architecture).
