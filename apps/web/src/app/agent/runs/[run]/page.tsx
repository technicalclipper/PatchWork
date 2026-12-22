import type { Metadata } from "next";
import { RunDetail } from "./detail";

type Params = Promise<{ run: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { run } = await params;
  return { title: `Run ${run}` };
}

export default async function Page({ params }: { params: Params }) {
  const { run } = await params;
  return (
    <div className="mx-auto max-w-6xl">
      <RunDetail run={decodeURIComponent(run)} />
    </div>
  );
}
