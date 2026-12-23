import type { Metadata } from "next";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import "./globals.css";
import { THEME_INIT_SCRIPT } from "@/lib/theme";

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
  twitter: { card: "summary_large_image", title: "TrailBlaze AI", description: DESCRIPTION },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        {/* Sets data-theme from the saved choice before first paint (no flash). */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
