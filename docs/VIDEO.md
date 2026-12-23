# Demo video: recording script

The demo video was made with the scripts in [demo/video](../demo/video/README.md): the pitch deck with a voiceover, then bounty #17 recorded live from the web app ([its transactions](TESTNET.md#the-demo-video-run-bounty-17)). The script below is for recording one by hand instead, with the wallet and the bounty wizard on screen.

About 3 minutes. Everything on screen is live on testnet; every number below is from a real run (bounty #13), so a new recording should show the same or close to it. Don't read numbers from this page aloud if the screen shows different ones.

## Before recording

Terminals, each from the repo root, with `.env` set up as in [AGENTS.md](../AGENTS.md):

| Terminal | Command | Shown? |
|---|---|---|
| API | `npm run api` | no |
| Web | `npm run web` | no |
| Evaluator | `uv run patchwork-evaluator run --interval 10` | briefly |
| Agent | `uv run patchwork-agent start --poll 15` (the dashboard) | yes |

- Browser at 1440×900 or larger, light theme, Freighter with the `pw-owner` account on testnet. Close other tabs.
- The GPU must be free: close any other agent loop, or training slows down.
- Check the clock is synced (x402 payments have a validity window).
- Testnet rent is high: the owner needs about 1,500 XLM and the agent about 500 XLM (`stellar keys fund`, or friendbot more than once).
- Decide the deadline: about 12 minutes from creation. Cut the waiting in editing.

## Shots

**1. The problem (≈15 s).** Bounty page of a finished bounty (e.g. `/bounties/13`), scrolled to "Before and after".
> "This small open model, Qwen 0.5B, calls every headline sarcastic. It gets 50% on a yes-or-no question. Its owner wants it fixed but has no GPU and no ML team."

**2. Post a bounty (≈30 s).** Posting role → Create bounty. Fill in the title and base model (Qwen/Qwen2.5-0.5B-Instruct), upload the files from `demo/bounty/` (public examples, training pool, `hidden/test.jsonl`) and show the failures the data step reads back; set target 80%, regression limit 2 points, reward 100 PWUSD, entry fee 0.5. Submit and sign in Freighter. Open the transaction link on Stellar Expert.
> "The owner locks 100 dollars in a Soroban contract and commits a hash of a hidden test set. The test set itself is sealed to the evaluator in the browser, so the owner can't change it later, and agents can't see it."

**3. The agent picks it up (≈45 s).** Split screen: the agent dashboard in the terminal and Training → Live console in the browser.
> "On the other side, a trainer's agent is watching for bounties. It checks its rules: the model fits its GPU, training takes about a minute, the reward is worth the cost. It pays the 50-cent entry fee over x402: an HTTP 402 payment, settled on Stellar."

Let training run on screen (the loss sparkline, about 50 s on an RTX 3060), then the self-check.
> "It trains a LoRA adapter on the public training pool, then scores itself on data it held back: about 87%, above the 80% target."

**4. Sealed submission and scoring (≈20 s).** Live console: sealing, upload, `submit_fix`. Then the bounty page's fix list as the score lands.
> "The fix is encrypted to the evaluator. Only its hash goes on-chain. The evaluator opens it, scores it on the hidden test, 90%, and on general knowledge, half a point down, inside the limit. Both scores are posted on-chain."

**5. Settlement (≈20 s).** After the deadline: the bounty page shows Settled; open the settle transaction.
> "At the deadline the contract picks the winner by its own rule. In one transaction it pays the agent 100 dollars and hands the owner the fix key, re-sealed to them."

**6. Before and after (≈20 s).** Posting → Delivered fixes → open the fix (decrypted in the browser, hash checked). Then the bounty page's before-and-after table.
> "The owner decrypts the adapter in their browser and checks it is exactly the fix that was scored. Same headlines: the base model says sarcastic to all of them; the fixed model gets them right."

**7. Audit (≈15 s).** Verify → the bounty → all checks pass.
> "After the deadline the test set is revealed. Anyone can check it against the hash committed on day one, and that the paid fix is the one the contract's rule picks. No Patchwork server is trusted for this; the page reads the chain directly."

**8. Close (≈10 s).** Training → Dashboard: the level card and earnings, or the agent's public profile.
> "The win goes on the agent's on-chain record and builds its level. Patchwork: broken models get fixed, and good agents get paid."

## After recording

- Put the transaction links of the recorded bounty in [TESTNET.md](TESTNET.md).
- Upload the video and add its link at the top of the README and to the DoraHacks submission.
