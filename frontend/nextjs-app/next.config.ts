import path from "path";
import type { NextConfig } from "next";
import { loadEnvConfig } from "@next/env";

// Read the single repository-root .env (two levels up). Variables already set
// in the environment (e.g. in Vercel's project settings) are not overridden,
// and only NEXT_PUBLIC_* values are exposed to the browser bundle.
// forceReload (4th argument) is required: Next has already loaded env files
// from this app folder before reading this config, and loadEnvConfig would
// otherwise return that cached result without reading the root .env.
loadEnvConfig(
  path.join(__dirname, "..", ".."),
  process.env.NODE_ENV !== "production",
  undefined,
  true,
);

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_API_URL:
      process.env.NEXT_PUBLIC_API_BASE_URL ||
      'http://localhost:8000',
  },
  async rewrites() {
    const apiBase =
      process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";
    return [
      {
        source: "/api/:path*",
        destination: `${apiBase}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
