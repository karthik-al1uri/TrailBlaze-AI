/**
 * Fixed user-facing copy for data states. Nothing here mentions servers,
 * ports, APIs, status codes or stack traces. Server text is only ever shown
 * for rate limits (the 429 `detail`), and only when the server sent one.
 */
export type ApiErrorKind =
  | "offline"
  | "server"
  | "rate_limited"
  | "unavailable"
  | "not_found"
  | "bad_request"
  | "auth_required"
  | "forbidden";

export const ERROR_COPY: Record<ApiErrorKind, string> = {
  offline: "Can't reach TrailBlaze. Check your connection and try again.",
  server: "Something went wrong on our end. Please try again.",
  rate_limited: "Too many requests right now. Please try again in a little while.",
  unavailable: "The assistant is unavailable right now. Try again in a minute.",
  not_found: "We couldn't find that.",
  bad_request: "That request didn't work. Please check it and try again.",
  auth_required: "Please sign in to continue.",
  forbidden: "You don't have access to that.",
};

/** Copy for a 403, by the `reason` the server sent. */
export const FORBIDDEN_COPY: Record<string, string> = {
  ai_not_enabled: "Ask AI is invite-only during the pilot.",
  admin_only: "This page is for the TrailBlaze admin.",
};

export const COPY = {
  trailListErrorTitle: "Can't reach TrailBlaze",
  trailListLoadFailedTitle: "Couldn't load trails",
  trailListLoading: "Loading trails…",
  offlineTitle: "Can't reach TrailBlaze",
  offlineHint: "Check your connection and try again.",
  similarUnavailableTitle: "Similar trails unavailable",
  similarUnavailableText: "The assistant is unavailable right now. Try again in a minute.",
  formOffline: "You're offline. Reconnect to send this.",
  assistantWaking: "Waking up the assistant…",
  routeNotFound: "This trail has no mapped route yet.",
  routeFailed: "Couldn't load the route. Please try again.",
  geocodeFailed: "Couldn't look up that place. Check your connection and try again.",
  geocodeNotFound: "Location not found. Try a more specific address.",
  driveFailed: "Couldn't work out that drive-time area. Please try again.",
  itineraryFailedTitle: "Couldn't build the itinerary",
  itineraryFailedDetail: "Please try again in a moment.",
  signInTitle: "Sign in to continue",
  signInText: "Sign in with Google to use this. Browsing, search and saving trails never need an account.",
  signInPrivacy: "We keep your name, email and photo private. Read the",
  pilotTitle: "Ask AI is invite-only during the pilot",
  pilotText: "Your account is signed in but not on the pilot list yet. Everything else in TrailBlaze works as usual.",
  accountLoadFailed: "Couldn't check your account. Please try again.",
  popupClosed: "The sign-in window was closed before it finished. Please try again.",
  popupBlocked: "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.",
  signInFailed: "We couldn't sign you in. Please try again.",
  signInDidntFinish: "Sign-in didn't finish. Try again.",
  signInUnavailable: "Sign-in isn't available right now. Please try again later.",
  signInNetwork: "Can't reach the sign-in service. Check your connection and try again.",
  deleteSignInLeft:
    "Your data was deleted, but removing your sign-in didn't finish. Please try Delete my account again.",
  adminOnly: "This page is for the TrailBlaze admin.",
} as const;
