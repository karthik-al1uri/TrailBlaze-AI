import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Proves to the backend that an /api request came through this proxy (the next.config.ts rewrite to
 * NEXT_PUBLIC_API_BASE_URL). When the server env PROXY_SHARED_SECRET is set, the request gets the header
 * `x-tb-proxy` (any client-sent value is overwritten); the backend then trusts x-vercel-forwarded-for
 * only when the header matches its own PROXY_SHARED_SECRET. Response headers are not touched
 * (CSP etc. come from next.config.ts headers()). With no secret this is a no-op.
 * TODO: verify on a Vercel preview that the header reaches the backend through the rewrite.
 */
export function middleware(request: NextRequest) {
  const secret = process.env.PROXY_SHARED_SECRET;
  if (!secret) return NextResponse.next();
  const headers = new Headers(request.headers);
  headers.set("x-tb-proxy", secret);
  return NextResponse.next({ request: { headers } });
}

// Only the API proxy; /__/auth, /admin pages and static assets are not matched.
export const config = { matcher: "/api/:path*" };
