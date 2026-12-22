import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-6xl">
      <div className="eyebrow">404</div>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Not found</h1>
      <p className="mt-2 text-sm text-muted">There is no bounty or page here. Bounty IDs come from the contract, starting at 1.</p>
      <Link href="/" className="mt-4 inline-block text-sm font-medium text-accent hover:underline">
        ← Back to bounties
      </Link>
    </div>
  );
}
