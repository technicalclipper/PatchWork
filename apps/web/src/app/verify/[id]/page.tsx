import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ApiUnavailable, getBounty } from "@/lib/api";
import { Verifier } from "./verifier";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  return { title: `Verify bounty #${id}` };
}

export default async function Page({ params }: { params: Params }) {
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id < 1) notFound();
  // The checks read the chain in the browser; the API only rules out ids
  // that do not exist (if it is down, the checks say so themselves).
  try {
    if (!(await getBounty(id))) notFound();
  } catch (e) {
    if (!(e instanceof ApiUnavailable)) throw e;
  }
  return (
    <div className="mx-auto max-w-4xl">
      <Verifier id={id} />
    </div>
  );
}
