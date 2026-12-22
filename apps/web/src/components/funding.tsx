"use client";

import { useCallback, useEffect, useState } from "react";
import { accountState, addTrustline, friendbot, requestFaucet, type AccountState, type PublicConfig } from "@/lib/browser";
import { formatAmount } from "@/lib/format";
import { Button, Notice } from "./form";
import { useApp } from "./providers";

/**
 * The owner's balance, and on testnet the steps to get test tokens:
 * XLM from Friendbot, a trustline to the token, then the API's faucet.
 */
export function Funding({ config, need, onState }: { config: PublicConfig; need?: bigint; onState?: (s: AccountState) => void }) {
  const { wallet } = useApp();
  const [state, setState] = useState<AccountState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const symbol = config.faucet.code ?? "tokens";

  const refresh = useCallback(async () => {
    if (!wallet.address) return;
    try {
      const s = await accountState(config, wallet.address);
      setState(s);
      onState?.(s);
    } catch {
      setError("Could not read the account from Horizon.");
    }
  }, [config, wallet.address, onState]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/reject|declin|cancel/i.test(msg) ? "Cancelled in the wallet." : msg);
    } finally {
      setBusy(null);
    }
  };

  if (!wallet.address) return null;
  if (!state) return <div className="h-16 animate-pulse rounded-md bg-surface-2" />;

  const enough = need === undefined || state.tokenUnits >= need;
  const testnet = config.networkPassphrase.startsWith("Test SDF");

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-sm">
        <span className="text-muted">
          Balance{" "}
          <span className={`num font-medium ${enough ? "text-fg" : "text-bad"}`}>
            {formatAmount(state.tokenUnits)} {symbol}
          </span>
        </span>
        <span className="text-muted">
          <span className="num">{Number(state.xlm).toFixed(2)}</span> XLM for fees
        </span>
        <button type="button" onClick={() => void refresh()} className="text-xs text-accent hover:underline">
          Refresh
        </button>
      </div>

      {!enough && testnet && config.faucet.enabled && (
        <Notice tone="warn" title={`Get test ${symbol}`}>
          <p>This is testnet: the steps below fund your wallet with free test tokens.</p>
          <ol className="mt-2 flex flex-col gap-2">
            <Step done={state.exists} label="Fund the account with test XLM (Friendbot)">
              <Button variant="secondary" className="h-8" disabled={busy !== null} onClick={() => void run("friendbot", () => friendbot(wallet.address!))}>
                {busy === "friendbot" ? "Funding…" : "Fund"}
              </Button>
            </Step>
            <Step done={state.trustsToken} label={`Trust ${symbol} (one transaction to sign)`}>
              <Button
                variant="secondary"
                className="h-8"
                disabled={busy !== null || !state.exists}
                onClick={() => void run("trust", () => addTrustline(config, wallet.address!, wallet.signTransaction))}
              >
                {busy === "trust" ? "Waiting for wallet…" : "Add trustline"}
              </Button>
            </Step>
            <Step done={false} label={`Receive ${config.faucet.amount} test ${symbol}`}>
              <Button
                variant="secondary"
                className="h-8"
                disabled={busy !== null || !state.trustsToken}
                onClick={() => void run("faucet", () => requestFaucet(wallet.address!))}
              >
                {busy === "faucet" ? "Sending…" : "Get tokens"}
              </Button>
            </Step>
          </ol>
        </Notice>
      )}
      {!enough && !(testnet && config.faucet.enabled) && (
        <Notice tone="warn">Your balance is below the reward. Add {symbol} to this wallet first.</Notice>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
    </div>
  );
}

function Step({ done, label, children }: { done: boolean; label: string; children: React.ReactNode }) {
  return (
    <li className="flex items-center justify-between gap-3">
      <span className={`flex items-center gap-2 ${done ? "text-muted line-through decoration-faint" : ""}`}>
        <span className={`inline-flex size-4 items-center justify-center rounded-full text-[10px] ${done ? "bg-ok text-white" : "border border-line-strong"}`}>
          {done ? "✓" : ""}
        </span>
        {label}
      </span>
      {!done && children}
    </li>
  );
}
