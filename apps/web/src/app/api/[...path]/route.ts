/**
 * The read-only API for the hosted snapshot (see services/api/src/snapshot.ts):
 * the API's own routes over apps/web/snapshot, answered by this Next.js app so
 * the whole site runs as Vercel functions. Locally the web app talks to the
 * real API instead (API_URL, NEXT_PUBLIC_API_URL).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { snapshotHandler } from "../../../../../../services/api/src/snapshot.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The working directory is the app folder locally and on Vercel; the repo root is a fallback.
const dir = [join(process.cwd(), "snapshot"), join(process.cwd(), "apps", "web", "snapshot")].find((d) => existsSync(d)) ?? "snapshot";
const handle = snapshotHandler(dir);

export { handle as DELETE, handle as GET, handle as HEAD, handle as OPTIONS, handle as POST, handle as PUT };
