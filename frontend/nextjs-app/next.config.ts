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

/** Host of the Firebase auth domain (NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN), or null when unset. */
function authDomainHost(): string | null {
  const raw = (process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || "").trim();
  return raw ? raw.replace(/^https?:\/\//, "").replace(/\/.*$/, "") : null;
}

/**
 * Content-Security-Policy, sent as Report-Only for now (nothing is blocked; violations show in the
 * browser console). Decisions:
 * - script-src 'unsafe-inline': Next's hydration data (self.__next_f.push) and the theme init script in
 *   <head> are inline. A nonce would need dynamic rendering for every page; revisit before enforcing.
 *   'unsafe-eval' is added in development only (React dev tools and HMR).
 * - style-src 'unsafe-inline': Leaflet and the map markers set inline styles.
 * - connect-src: same origin (the API goes through the /api proxy), Nominatim, iNaturalist, Open-Meteo,
 *   and the Firebase auth endpoints.
 * - img-src https: because trail photos come from several hosts (iNaturalist, Wikimedia, Google profile
 *   pictures) and map tiles from OpenStreetMap, OpenTopoMap, Esri and Waymarked Trails; data: and blob:
 *   are used by Leaflet markers and generated thumbnails.
 * - frame-src: Firebase's sign-in popup and redirect helper page lives on the auth domain
 *   (/__/auth/iframe), plus accounts.google.com.
 */
function contentSecurityPolicy(): string {
  const isDev = process.env.NODE_ENV !== "production";
  const authHost = authDomainHost();
  const firebase = [
    ...(authHost ? [`https://${authHost}`] : []),
    "https://*.firebaseapp.com",
    "https://apis.google.com",
    "https://accounts.google.com",
    "https://www.googleapis.com",
    "https://securetoken.googleapis.com",
    "https://identitytoolkit.googleapis.com",
  ];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : []), "https://apis.google.com"],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "font-src": ["'self'", "data:"],
    "connect-src": [
      "'self'",
      "https://nominatim.openstreetmap.org",
      "https://api.inaturalist.org",
      "https://api.open-meteo.com",
      ...firebase,
      ...(isDev ? ["ws:", "http://localhost:*"] : []),
    ],
    "frame-src": ["'self'", ...firebase],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_APP_VERSION: appVersion(),
    // Always defined, so a build without the e2e flag inlines "" and the test-only auth code is removed.
    // "1" streams the Ask answer (default); "0" uses the plain JSON POST /api/chat.
    NEXT_PUBLIC_CHAT_STREAM: process.env.NEXT_PUBLIC_CHAT_STREAM === "0" ? "0" : "1",
    NEXT_PUBLIC_E2E_AUTH: process.env.NEXT_PUBLIC_E2E_AUTH === "1" ? "1" : "",
    // Feedback form link in Me > About, inlined at build time. Empty hides the link.
    NEXT_PUBLIC_FEEDBACK_FORM_URL: process.env.FEEDBACK_FORM_URL || process.env.NEXT_PUBLIC_FEEDBACK_FORM_URL || "",
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy() },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "geolocation=(self), camera=(), microphone=(self)" },
        ],
      },
    ];
  },
  async rewrites() {
    const apiBase =
      process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";
    const projectId = (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "").trim();
    // The installed app signs in by redirect with authDomain = its own host, so Firebase's auth handler
    // (and its init.json) is proxied from the same origin; see firebaseClient.ts.
    const firebaseProxy = projectId
      ? ["auth", "firebase"].map((dir) => ({
          source: `/__/${dir}/:path*`,
          destination: `https://${projectId}.firebaseapp.com/__/${dir}/:path*`,
        }))
      : [];
    return [
      {
        source: "/api/:path*",
        destination: `${apiBase}/api/:path*`,
      },
      ...firebaseProxy,
    ];
  },
};

export default nextConfig;
