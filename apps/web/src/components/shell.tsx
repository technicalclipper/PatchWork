"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { shorten } from "@/lib/format";
import { CopyButton } from "./client";
import { roleForPath } from "@/lib/prefs";
import { useApp, type Role } from "./providers";

/** Set on the hosted site, which serves a read-only snapshot of testnet (apps/web/snapshot). */
const SNAPSHOT = process.env.NEXT_PUBLIC_SNAPSHOT === "1";
const REPO = "https://github.com/technicalclipper/PatchWork#try-it";

function SnapshotNote() {
  return (
    <a
      href={REPO}
      target="_blank"
      rel="noreferrer"
      title="This site shows a snapshot of Patchwork on Stellar testnet. Posting, entering and the live console run when you start it yourself."
      className="hidden items-center gap-2 rounded-full border border-line px-3 py-1 text-xs text-muted transition-colors hover:border-line-strong hover:text-fg sm:inline-flex"
    >
      <span className="size-1.5 rounded-full bg-warn" />
      Read-only snapshot of testnet
      <span className="text-accent">Run it live: npm run demo →</span>
    </a>
  );
}

interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
  match: (path: string) => boolean;
}

const Icon = {
  board: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="M2.5 6.5h11M6.5 6.5v7" />
    </svg>
  ),
  plus: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <path d="M8 3.5v9M3.5 8h9" strokeLinecap="round" />
    </svg>
  ),
  stack: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <path d="M8 2.5 13.5 5 8 7.5 2.5 5 8 2.5Z" strokeLinejoin="round" />
      <path d="m2.5 8 5.5 2.5L13.5 8M2.5 11 8 13.5l5.5-2.5" strokeLinejoin="round" />
    </svg>
  ),
  key: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <circle cx="5.5" cy="10.5" r="3" />
      <path d="m7.75 8.25 5.75-5.75M11 5l1.5 1.5" strokeLinecap="round" />
    </svg>
  ),
  receipt: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <path d="M3.5 2.5h9v11l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1v-11Z" strokeLinejoin="round" />
      <path d="M6 6h4M6 9h4" strokeLinecap="round" />
    </svg>
  ),
  shield: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <path d="M8 1.75 2.75 3.5v4c0 3.1 2.2 5.4 5.25 6.75 3.05-1.35 5.25-3.65 5.25-6.75v-4L8 1.75Z" strokeLinejoin="round" />
      <path d="m5.75 8 1.5 1.5 3-3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  trophy: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <path d="M5 2.75h6v3.5a3 3 0 0 1-6 0v-3.5ZM5 4H2.75v.75A2.25 2.25 0 0 0 5 7M11 4h2.25v.75A2.25 2.25 0 0 1 11 7M8 9.25v2.5M5.5 13.25h5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  gauge: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <path d="M2.75 11.5a5.25 5.25 0 1 1 10.5 0" strokeLinecap="round" />
      <path d="M8 11.5 10.5 7" strokeLinecap="round" />
    </svg>
  ),
  terminal: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <rect x="2" y="2.75" width="12" height="10.5" rx="1.75" />
      <path d="m5 6.5 2 1.75L5 10M8.5 10.25H11" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  history: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <path d="M2.75 8a5.25 5.25 0 1 0 1.6-3.78M2.75 2.75v2.5h2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 5.25V8l1.75 1.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  search: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4" aria-hidden>
      <circle cx="7" cy="7" r="4.25" />
      <path d="M10.25 10.25 13.5 13.5" strokeLinecap="round" />
    </svg>
  ),
};

/**
 * Each role's pages. Steps 13 and 14 add the poster pages (Create, My
 * bounties, Delivered fixes) and the trainer pages (Dashboard, Live, History).
 */
const NAV: Record<Role, NavItem[]> = {
  posting: [
    { href: "/", label: "Bounty board", icon: Icon.board, match: (p) => p === "/" || p.startsWith("/bounties") },
    { href: "/create", label: "Create bounty", icon: Icon.plus, match: (p) => p === "/create" },
    { href: "/mine", label: "My bounties", icon: Icon.stack, match: (p) => p === "/mine" },
    { href: "/fixes", label: "Delivered fixes", icon: Icon.key, match: (p) => p.startsWith("/fixes") },
    { href: "/payments", label: "Payments", icon: Icon.receipt, match: (p) => p === "/payments" },
    { href: "/agents", label: "Leaderboard", icon: Icon.trophy, match: (p) => p.startsWith("/agents") },
    { href: "/verify", label: "Verify", icon: Icon.shield, match: (p) => p.startsWith("/verify") },
  ],
  training: [
    { href: "/agent", label: "Dashboard", icon: Icon.gauge, match: (p) => p === "/agent" },
    { href: "/agent/live", label: "Live console", icon: Icon.terminal, match: (p) => p === "/agent/live" },
    { href: "/agent/history", label: "History", icon: Icon.history, match: (p) => p.startsWith("/agent/history") || p.startsWith("/agent/runs") },
    { href: "/", label: "Find bounties", icon: Icon.search, match: (p) => p === "/" || p.startsWith("/bounties") },
    { href: "/agents", label: "Leaderboard", icon: Icon.trophy, match: (p) => p.startsWith("/agents") },
    { href: "/verify", label: "Verify", icon: Icon.shield, match: (p) => p.startsWith("/verify") },
  ],
};

export function Shell({ children, network }: { children: ReactNode; network: string }) {
  const path = usePathname();
  const { role: saved, setRole } = useApp();
  const role = roleForPath(path) ?? saved;
  useEffect(() => {
    const r = roleForPath(path);
    if (r && r !== saved) setRole(r);
  }, [path, saved, setRole]);

  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line bg-surface md:flex">
        <div className="flex h-14 items-center px-4">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight text-fg">
            <Logo />
            Patchwork
          </Link>
        </div>

        <div className="px-3 pt-1 pb-4">
          <RoleSwitch role={role} onChange={setRole} />
        </div>

        <nav className="flex flex-col gap-0.5 px-3" aria-label="Main">
          {NAV[role].map((item) => {
            const active = item.match(path);
            return (
              <Link
                key={item.label}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex h-8 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors ${
                  active ? "bg-surface-2 font-medium text-fg" : "text-muted hover:bg-surface-2 hover:text-fg"
                }`}
              >
                <span className={active ? "text-fg" : "text-faint"}>{item.icon}</span>
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="mt-auto flex items-center justify-between border-t border-line px-4 py-3">
          <span className="inline-flex items-center gap-1.5 text-xs text-muted">
            <span className="size-1.5 rounded-full bg-warn" aria-hidden />
            Stellar {network}
          </span>
          <ThemeToggle />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-20 border-b border-line bg-bg/85 backdrop-blur-md">
        <header className="flex h-14 items-center gap-2 px-4 sm:gap-3 sm:px-8">
          <Link href="/" className="flex items-center gap-2 font-semibold md:hidden">
            <Logo />
          </Link>
          <div className="md:hidden">
            <RoleSwitch role={role} onChange={setRole} compact />
          </div>
          {SNAPSHOT && <SnapshotNote />}
          <div className="ml-auto flex items-center gap-2">
            <div className="md:hidden">
              <ThemeToggle />
            </div>
            <WalletButton />
          </div>
        </header>
        {/* Below md the sidebar is hidden: the same links, in a row that scrolls sideways. */}
        <nav className="-mt-1 flex gap-1 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:px-8 md:hidden" aria-label="Main">
          {NAV[role].map((item) => {
            const active = item.match(path);
            return (
              <Link
                key={item.label}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[13px] whitespace-nowrap transition-colors ${
                  active ? "bg-surface-2 font-medium text-fg" : "text-muted hover:text-fg"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
        </div>
        <main className="flex-1 px-4 py-8 sm:px-8">{children}</main>
      </div>
    </div>
  );
}

function RoleSwitch({ role, onChange, compact }: { role: Role; onChange: (r: Role) => void; compact?: boolean }) {
  const options: { value: Role; label: string }[] = [
    { value: "posting", label: "Posting" },
    { value: "training", label: "Training" },
  ];
  return (
    <div role="radiogroup" aria-label="Role" className={`grid grid-cols-2 rounded-md bg-surface-2 p-0.5 ${compact ? "w-36 sm:w-44" : ""}`}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={role === o.value}
          onClick={() => onChange(o.value)}
          className={`h-7 rounded-[5px] text-sm transition-all ${
            role === o.value ? "bg-surface font-medium text-fg shadow-sm" : "text-muted hover:text-fg"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function ThemeToggle() {
  const { theme, setTheme } = useApp();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      aria-label={`Switch to ${next} mode`}
      title={`Switch to ${next} mode`}
      className="inline-flex size-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg"
    >
      {theme === "dark" ? (
        <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <circle cx="8" cy="8" r="3" />
          <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" strokeLinecap="round" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
}

function WalletButton() {
  const { wallet } = useApp();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  if (!wallet.address) {
    return (
      <div className="flex items-center gap-3">
        {wallet.error && <span className="hidden text-xs text-bad sm:inline">{wallet.error}</span>}
        <button
          type="button"
          onClick={() => void wallet.connect()}
          disabled={wallet.status === "connecting"}
          className="inline-flex h-8 items-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-60"
        >
          {wallet.status === "connecting" ? "Connecting…" : "Connect wallet"}
        </button>
      </div>
    );
  }

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="inline-flex h-8 shrink-0 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-sm transition-colors hover:border-line-strong"
      >
        <span className="size-2 rounded-full bg-ok" aria-hidden />
        <span className="num whitespace-nowrap">{shorten(wallet.address)}</span>
        <svg viewBox="0 0 16 16" className="hidden size-3 text-faint sm:block" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
          <path d="m4 6 4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div role="menu" className="card absolute right-0 mt-1.5 w-72 p-1.5 shadow-md">
          <div className="px-2.5 pt-1.5 pb-2.5">
            <div className="eyebrow">Connected</div>
            <div className="mt-1 flex items-center gap-1.5">
              <span className="num truncate text-sm text-fg-2">{shorten(wallet.address, 10, 8)}</span>
              <CopyButton value={wallet.address} label="Copy address" />
            </div>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void wallet.disconnect();
            }}
            className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-sm text-fg-2 hover:bg-surface-2"
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}

/** The mark: a square with one corner patched. */
export function Logo() {
  return (
    <svg viewBox="0 0 20 20" className="size-5" aria-hidden>
      <rect x="1.5" y="1.5" width="17" height="17" rx="4" fill="none" stroke="currentColor" strokeWidth="1.75" />
      <path d="M10.5 10.5h8v4a4 4 0 0 1-4 4h-4z" fill="var(--accent)" />
    </svg>
  );
}
