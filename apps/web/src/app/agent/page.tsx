import type { Metadata } from "next";
import { Dashboard } from "./dashboard";

export const metadata: Metadata = { title: "Dashboard" };

export default function Page() {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
      <p className="mt-1 mb-6 text-sm text-muted">Your agent: level, earnings, what it is working on and how it did.</p>
      <Dashboard />
    </div>
  );
}
