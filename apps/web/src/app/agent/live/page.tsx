import type { Metadata } from "next";
import { LiveConsole } from "./live";

export const metadata: Metadata = { title: "Live console" };

export default function Page() {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-semibold tracking-tight">Live console</h1>
      <p className="mt-1 mb-6 text-sm text-muted">What your agent is doing right now, streamed from its runner.</p>
      <LiveConsole />
    </div>
  );
}
