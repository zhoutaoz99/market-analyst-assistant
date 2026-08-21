import type { NextConfig } from "next";
import path from "node:path";

const historyWaitMs = Number(process.env.WERSS_HISTORY_SYNC_WAIT_MS ?? 1_800_000);
const proxyTimeoutMs = Number.isFinite(historyWaitMs)
  ? Math.max(60_000, historyWaitMs + 60_000)
  : 1_860_000;

const nextConfig: NextConfig = {
  allowedDevOrigins: ["*.*.*.*"],
  output: "standalone",
  turbopack: { root: path.join(process.cwd(), "../..") },
  experimental: { proxyTimeout: proxyTimeoutMs },
  async rewrites() {
    const api = process.env.API_INTERNAL_URL ?? "http://localhost:3001";
    return [
      { source: "/backend/:path*", destination: `${api}/:path*` },
    ];
  },
};

export default nextConfig;
