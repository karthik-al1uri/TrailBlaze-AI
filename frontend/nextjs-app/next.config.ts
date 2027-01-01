import { execFileSync } from "child_process";
import fs from "fs";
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

/**
 * "<package version>+<short git sha>", e.g. 0.1.0+a1b2c3d. The SHA comes from, in order:
 * VERCEL_GIT_COMMIT_SHA (Vercel builds), BUILD_GIT_SHA (a `--build-env` value for CLI builds, which
 * have no .git), then `git rev-parse`. With none of them the version is the package version alone.
 * An explicit NEXT_PUBLIC_APP_VERSION wins.
 */
function appVersion(): string {
  if (process.env.NEXT_PUBLIC_APP_VERSION) return process.env.NEXT_PUBLIC_APP_VERSION;
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")) as { version: string };
  let sha = (process.env.VERCEL_GIT_COMMIT_SHA || process.env.BUILD_GIT_SHA || "").trim();
  if (!sha) {
    try {
      sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
        cwd: __dirname,
        stdio: ["ignore", "pipe", "ignore"],
      })
        .toString()
        .trim();
    } catch {
      sha = "";
    }
  }
  return sha ? `${pkg.version}+${sha.slice(0, 7)}` : pkg.version;
}

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_APP_VERSION: appVersion(),
    // Always defined, so a build without the e2e flag inlines "" and the test-only auth code is removed.
    // "1" streams the Ask answer (default); "0" uses the plain JSON POST /api/chat.
    NEXT_PUBLIC_CHAT_STREAM: process.env.NEXT_PUBLIC_CHAT_STREAM === "0" ? "0" : "1",
    NEXT_PUBLIC_E2E_AUTH: process.env.NEXT_PUBLIC_E2E_AUTH === "1" ? "1" : "",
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
