import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["*.*.*.*"],
  output: "standalone",
  turbopack: { root: path.join(process.cwd(), "../..") },
  experimental: { proxyTimeout: 3_600_000 },
  async rewrites() {
    const api = process.env.API_INTERNAL_URL ?? "http://localhost:3001";
    return [
      { source: "/backend/:path*", destination: `${api}/:path*` },
    ];
  },
};

export default nextConfig;
