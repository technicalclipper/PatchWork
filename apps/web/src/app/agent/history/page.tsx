import type { Metadata } from "next";
import { History } from "./history";

export const metadata: Metadata = { title: "History" };

export default function Page() {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-semibold tracking-tight">History</h1>
      <p className="mt-1 mb-6 text-sm text-muted">Every run: the bounty, the strategy, the score and what it earned or cost.</p>
      <History />
    </div>
  );
}
