import { resolve } from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  devIndicators: { position: "bottom-right" },
  // The repo keeps its own AGENTS.md; Next.js should not write one here.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // The repo root holds other lockfiles (Rust, uv) and the npm workspace.
  turbopack: { root: resolve(import.meta.dirname, "../..") },
  // The hosted snapshot's data ships with its API route.
  outputFileTracingIncludes: { "/api/[...path]": ["./snapshot/**/*"] },
};

export default config;
