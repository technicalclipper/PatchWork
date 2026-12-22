"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { parseRole, ROLE_KEY, type Role } from "@/lib/prefs";

export type { Role };
export type Theme = "light" | "dark";

interface AppState {
  role: Role;
  setRole: (role: Role) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  wallet: WalletState;
}

export interface WalletState {
  address: string | null;
  status: "idle" | "connecting" | "connected" | "error";
  error: string | null;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  /** Signs a transaction with the connected wallet (Stellar Wallets Kit). */
  signTransaction: (xdr: string, opts?: { networkPassphrase?: string; address?: string }) => Promise<{ signedTxXdr: string; signerAddress?: string }>;
  /** Signs a SEP-53 message; returns the wallet's signature as given. */
  signMessage: (message: string) => Promise<string>;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useApp outside <Providers>");
  return ctx;
}

const THEME_KEY = "patchwork.theme";
const WALLET_KEY = "patchwork.wallet";

type Kit = typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit;

/** Loads and starts the Stellar Wallets Kit once, in the browser only. */
async function loadKit(theme: Theme, walletId?: string): Promise<Kit> {
  const [{ StellarWalletsKit }, { defaultModules }, types] = await Promise.all([
    import("@creit.tech/stellar-wallets-kit/sdk"),
    import("@creit.tech/stellar-wallets-kit/modules/utils"),
    import("@creit.tech/stellar-wallets-kit/types"),
  ]);
  StellarWalletsKit.init({
    modules: defaultModules(),
    network: types.Networks.TESTNET,
    theme: theme === "dark" ? types.SwkAppDarkTheme : types.SwkAppLightTheme,
    authModal: { showInstallLabel: true, hideUnsupportedWallets: false },
    ...(walletId ? { selectedWalletId: walletId } : {}),
  });
  return StellarWalletsKit;
}

const saveRole = (r: Role) => {
  localStorage.setItem(ROLE_KEY, r);
  document.cookie = `${ROLE_KEY}=${r}; path=/; max-age=31536000; samesite=lax`;
};

export function Providers({ children, initialRole }: { children: ReactNode; initialRole?: Role }) {
  const [role, setRoleState] = useState<Role>(initialRole ?? "posting");
  const [theme, setThemeState] = useState<Theme>("light");
  const [address, setAddress] = useState<string | null>(null);
  const [status, setStatus] = useState<WalletState["status"]>("idle");
  const [error, setError] = useState<string | null>(null);
  const kit = useRef<Promise<Kit> | null>(null);
  const walletId = useRef<string | undefined>(undefined);

  useEffect(() => {
    const r = parseRole(localStorage.getItem(ROLE_KEY));
    if (r) {
      setRoleState(r);
      if (!document.cookie.includes(`${ROLE_KEY}=`)) saveRole(r); // saved before the cookie existed
    }
    setThemeState(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
    try {
      const saved = JSON.parse(localStorage.getItem(WALLET_KEY) ?? "null") as { address?: string; walletId?: string } | null;
      if (saved?.address) {
        walletId.current = saved.walletId;
        setAddress(saved.address);
        setStatus("connected");
      }
    } catch {
      localStorage.removeItem(WALLET_KEY);
    }
  }, []);

  const setRole = useCallback((r: Role) => {
    setRoleState(r);
    saveRole(r);
  }, []);

  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    document.documentElement.dataset.theme = t;
    localStorage.setItem(THEME_KEY, t);
    void kit.current?.then(async (k) => {
      const types = await import("@creit.tech/stellar-wallets-kit/types");
      k.setTheme(t === "dark" ? types.SwkAppDarkTheme : types.SwkAppLightTheme);
    });
  }, []);

  const getKit = useCallback(() => (kit.current ??= loadKit(theme, walletId.current)), [theme]);

  const connect = useCallback(async () => {
    setStatus("connecting");
    setError(null);
    try {
      const k = await getKit();
      const { address: a } = await k.authModal();
      walletId.current = k.selectedModule?.productId;
      setAddress(a);
      setStatus("connected");
      localStorage.setItem(WALLET_KEY, JSON.stringify({ address: a, walletId: walletId.current }));
    } catch (e) {
      // Closing the modal rejects too: that is not an error worth showing.
      const message = e instanceof Error ? e.message : (e as { message?: string })?.message;
      const closed = !message || /clos|cancel|reject/i.test(message);
      setStatus(address ? "connected" : closed ? "idle" : "error");
      setError(closed ? null : message ?? "Could not connect the wallet");
    }
  }, [getKit, address]);

  const disconnect = useCallback(async () => {
    try {
      if (kit.current) await (await kit.current).disconnect();
    } finally {
      setAddress(null);
      setStatus("idle");
      localStorage.removeItem(WALLET_KEY);
    }
  }, []);

  const signTransaction = useCallback<WalletState["signTransaction"]>(
    async (xdr, opts) => {
      if (!address) throw new Error("connect a wallet first");
      const k = await getKit();
      return k.signTransaction(xdr, { address, ...opts });
    },
    [address, getKit],
  );

  const signMessage = useCallback<WalletState["signMessage"]>(
    async (message) => {
      if (!address) throw new Error("connect a wallet first");
      const k = await getKit();
      const { signedMessage } = await k.signMessage(message, { address });
      return signedMessage;
    },
    [address, getKit],
  );

  const value = useMemo<AppState>(
    () => ({ role, setRole, theme, setTheme, wallet: { address, status, error, connect, disconnect, signTransaction, signMessage } }),
    [role, setRole, theme, setTheme, address, status, error, connect, disconnect, signTransaction, signMessage],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Set before first paint (in <head>) so a dark-mode page never flashes light. */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_KEY}");if(t!=="light"&&t!=="dark"){t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}document.documentElement.dataset.theme=t}catch(e){}})()`;
