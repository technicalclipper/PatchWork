"use client";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="card mx-auto max-w-2xl p-6">
      <h1 className="font-medium">Something went wrong loading this page</h1>
      <p className="mt-2 text-sm text-muted">{error.message || "Unexpected error."}</p>
      <button
        type="button"
        onClick={reset}
        className="mt-4 inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm hover:border-line-strong"
      >
        Try again
      </button>
    </div>
  );
}
