import type { Metadata } from "next";
import { DeliveredFixes } from "@/components/owner";

export const metadata: Metadata = { title: "Delivered fixes" };

export default function Page() {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-semibold tracking-tight">Delivered fixes</h1>
      <p className="mt-1 mb-8 text-sm text-muted">Winning fixes, sealed to your key. Open one to decrypt and download it.</p>
      <DeliveredFixes />
    </div>
  );
}
