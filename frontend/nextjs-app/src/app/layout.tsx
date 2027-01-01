import type { Metadata, Viewport } from "next";
import "leaflet/dist/leaflet.css";
import "./globals.css";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import { SKI_INIT_SCRIPT } from "@/lib/skiInit";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";

const DESCRIPTION = "AI-powered outdoor guidance for Colorado trails: find a hike, check conditions and ask questions.";

export const metadata: Metadata = {
  metadataBase: new URL("https://trailblaze-ai-theta.vercel.app"),
  title: "TrailBlaze AI",
  description: DESCRIPTION,
  openGraph: {
    type: "website",
    siteName: "TrailBlaze AI",
    title: "TrailBlaze AI",
    description: DESCRIPTION,
  },
  applicationName: "TrailBlaze",
  // Home Screen install on iOS: opens full screen; the default status bar style keeps the top clear of the notch.
  appleWebApp: { capable: true, title: "TrailBlaze", statusBarStyle: "default" },
  icons: {
    icon: [{ url: "/favicon.ico", sizes: "any" }, { url: "/icon.svg", type: "image/svg+xml" }],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  twitter: { card: "summary_large_image", title: "TrailBlaze AI", description: DESCRIPTION },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f6f5" },
    { media: "(prefers-color-scheme: dark)", color: "#0e1210" },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Sets data-theme from the saved choice before first paint (no flash). */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT + SKI_INIT_SCRIPT }} />
      </head>
      <body className="antialiased">
        {children}
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
