# Apps

## `web/`: the Patchwork web app

Next.js 16 (App Router, Turbopack), React 19, Tailwind 4 and the Stellar Wallets Kit. Pages render on the server from the [Patchwork API](../services/api/README.md), so the browser never talks to the API directly.

```bash
npm install            # from the repo root
npm run api            # the API, http://localhost:8787
npm run web            # http://localhost:3000
npm run test:web       # formatting and leaderboard logic
npm run web:build      # production build (also type-checks)
```

Settings (`apps/web/.env.local`, see `.env.example`): `API_URL` (default `http://localhost:8787`), `NEXT_PUBLIC_TOKEN_SYMBOL` (default `PWUSD`), `NEXT_PUBLIC_EXPLORER_NETWORK` (`testnet` or `public`).

### Pages

| Page | What it shows |
|---|---|
| `/` Bounty board | Bounties by status (Open, Scoring, Settled, Refunded, All), sortable by newest, reward or deadline. Reward, target, best score, live countdown. Counts and total paid out. Refreshes while bounties are open |
| `/bounties/<id>` Public bounty page | The failure, then the score scale: the base model's score, the target line and the winning (or leading) fix's score on the hidden test. Below it, the base model's and the fix's real answers on the public examples, from the evaluator's published report. Leaderboard with each fix's score, general-knowledge change and standing. Every contract event with Stellar Expert links. Terms, on-chain proof (contract, test-set commitment, evaluator, reveal) and the spec |

Not built yet: the poster pages (Create bounty, My bounties, Delivered fixes) in step 13 and the trainer pages (Dashboard, Live console, History) in step 14 of [docs/PLAN.md](../docs/PLAN.md#14-product-and-ui).

### Design

All colours, type sizes, spacing and radii are in one file, [src/app/tokens.css](web/src/app/tokens.css), with light and dark values; components use them through Tailwind utilities (`bg-surface`, `text-muted`, `text-ok`). One accent colour; green, red and amber only mean passed, failed and pending. Geist for text, Geist Mono with tabular numbers for amounts, scores and hashes. Hashes and IDs are shortened, copyable and link to Stellar Expert.

The **Posting / Training** switch in the sidebar picks which pages the sidebar lists; the wallet stays connected across both. The choice and the theme are kept in the browser.

### Code

| Path | Purpose |
|---|---|
| `src/app/tokens.css` | Design tokens |
| `src/app/page.tsx` | Bounty board |
| `src/app/bounties/[id]/page.tsx` | Public bounty page |
| `src/components/providers.tsx` | Role, theme and wallet state (Stellar Wallets Kit, loaded in the browser only) |
| `src/components/shell.tsx` | Sidebar, role switch, wallet menu, theme toggle |
| `src/components/ui.tsx` | Badges, hashes, amounts, the score scale, empty and error states |
| `src/lib/api.ts` | Server-side API reads |
| `src/lib/bounty.ts` | Phases, leaderboard order and each fix's standing |
| `src/lib/format.ts` | Amounts, scores, IDs and times |
