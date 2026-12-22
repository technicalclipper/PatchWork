"use client";

import { useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { ApiDown } from "./ui";
import { useApp } from "./providers";

export function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-sm font-medium text-fg">
        {label}
      </label>
      {children}
      {error ? <p className="text-xs text-bad">{error}</p> : hint ? <p className="text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

const inputClass =
  "h-9 w-full rounded-md border border-line bg-surface px-3 text-sm text-fg placeholder:text-faint transition-colors hover:border-line-strong focus:border-accent focus:outline-none aria-invalid:border-bad";

export function Input({ suffix, className = "", ...props }: InputHTMLAttributes<HTMLInputElement> & { suffix?: ReactNode }) {
  if (!suffix) return <input {...props} className={`${inputClass} ${className}`} />;
  return (
    <div className="relative">
      <input {...props} className={`${inputClass} pr-16 ${className}`} />
      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted">{suffix}</span>
    </div>
  );
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`${inputClass} h-auto min-h-24 py-2 leading-relaxed ${props.className ?? ""}`} />;
}

type Variant = "primary" | "secondary" | "ghost";
const VARIANT: Record<Variant, string> = {
  primary: "bg-accent text-accent-fg hover:bg-accent-hover",
  secondary: "border border-line bg-surface text-fg hover:border-line-strong",
  ghost: "text-muted hover:bg-surface-2 hover:text-fg",
};

export function Button({ variant = "primary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex h-9 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${VARIANT[variant]} ${className}`}
    />
  );
}

const OFFLINE = /^can't reach the Patchwork API at (\S+)$/;

/** A failed load: the "API offline" card when the API is down, otherwise the message. */
export function LoadError({ message, title }: { message: string; title?: string }) {
  const offline = OFFLINE.exec(message);
  if (offline) return <ApiDown url={offline[1]!} />;
  return (
    <Notice tone="bad" title={title}>
      {message}
    </Notice>
  );
}

export function Notice({ tone = "info", title, children }: { tone?: "info" | "warn" | "bad" | "ok"; title?: string; children: ReactNode }) {
  const cls = {
    info: "border-line bg-surface-2 text-fg-2",
    warn: "border-warn/30 bg-warn-soft text-fg-2",
    bad: "border-bad/30 bg-bad-soft text-fg-2",
    ok: "border-ok/30 bg-ok-soft text-fg-2",
  }[tone];
  return (
    <div className={`rounded-md border px-3.5 py-3 text-sm ${cls}`} role={tone === "bad" ? "alert" : undefined}>
      {title && <div className="mb-0.5 font-medium text-fg">{title}</div>}
      {children}
    </div>
  );
}

export interface PickedFile {
  name: string;
  bytes: Uint8Array;
  text: string;
}

/** A drop zone that reads one file into memory. Nothing is uploaded here. */
export function FileDrop({
  label,
  accept = ".jsonl,.json,application/x-ndjson",
  file,
  onFile,
  invalid,
  children,
}: {
  label: string;
  accept?: string;
  file: PickedFile | null;
  onFile: (f: PickedFile | null) => void;
  invalid?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const read = async (f: File | undefined) => {
    if (!f) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    onFile({ name: f.name, bytes, text: new TextDecoder().decode(bytes) });
  };
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void read(e.dataTransfer.files[0]);
      }}
      className={`rounded-lg border border-dashed px-4 py-4 transition-colors ${
        over ? "border-accent bg-accent-soft" : invalid ? "border-bad" : "border-line-strong"
      }`}
    >
      <input id={id} ref={input} type="file" accept={accept} className="sr-only" onChange={(e) => void read(e.target.files?.[0])} aria-label={label} />
      {file ? (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{file.name}</div>
            <div className="text-xs text-muted">{formatBytes(file.bytes.length)}</div>
          </div>
          <div className="flex shrink-0 gap-1">
            <Button variant="ghost" className="h-8 px-2.5" onClick={() => input.current?.click()}>
              Replace
            </Button>
            <Button variant="ghost" className="h-8 px-2.5" onClick={() => onFile(null)}>
              Remove
            </Button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={() => input.current?.click()} className="flex w-full flex-col items-start gap-0.5 text-left">
          <span className="text-sm font-medium text-fg">
            Drop a file or <span className="text-accent">browse</span>
          </span>
          <span className="text-xs text-muted">{label}</span>
        </button>
      )}
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Shows children only with a wallet connected; otherwise a prompt to connect. */
export function WalletGate({ title, children }: { title: string; children: ReactNode }) {
  const { wallet } = useApp();
  if (wallet.address) return <>{children}</>;
  return (
    <div className="card max-w-xl p-6">
      <h2 className="font-medium">{title}</h2>
      <p className="mt-1.5 text-sm text-muted">Connect a Stellar wallet on testnet. Your address is your account: there is no sign-up.</p>
      <Button className="mt-4" onClick={() => void wallet.connect()} disabled={wallet.status === "connecting"}>
        {wallet.status === "connecting" ? "Connecting…" : "Connect wallet"}
      </Button>
    </div>
  );
}
