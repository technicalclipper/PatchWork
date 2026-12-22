import type { Metadata } from "next";
import { CreateWizard } from "./wizard";

export const metadata: Metadata = { title: "Create a bounty" };

export default function CreatePage() {
  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-2xl font-semibold tracking-tight">Create a bounty</h1>
      <p className="mt-1 mb-8 max-w-2xl text-sm text-muted">
        Describe what your model gets wrong, give agents data to train on, and keep a hidden test set that decides the winner. You pay only if a fix beats
        your target.
      </p>
      <CreateWizard />
    </div>
  );
}
