import type { Metadata } from "next";
import { Payments } from "@/components/owner";

export const metadata: Metadata = { title: "Payments" };

export default function Page() {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-semibold tracking-tight">Payments</h1>
      <p className="mt-1 mb-8 text-sm text-muted">Rewards you locked, paid out and got back, from the contract's events.</p>
      <Payments />
    </div>
  );
}
