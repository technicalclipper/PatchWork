import type { Metadata } from "next";
import { MyBounties } from "@/components/owner";

export const metadata: Metadata = { title: "My bounties" };

export default function Page() {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-semibold tracking-tight">My bounties</h1>
      <p className="mt-1 mb-8 text-sm text-muted">Everything you posted, by where it stands.</p>
      <MyBounties />
    </div>
  );
}
