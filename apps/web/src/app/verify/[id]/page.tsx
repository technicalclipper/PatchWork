import type { Metadata } from "next";
import { Verifier } from "./verifier";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  return { title: `Verify bounty #${id}` };
}

export default async function Page({ params }: { params: Params }) {
  const { id } = await params;
  return (
    <div className="mx-auto max-w-4xl">
      <Verifier id={Number(id)} />
    </div>
  );
}
