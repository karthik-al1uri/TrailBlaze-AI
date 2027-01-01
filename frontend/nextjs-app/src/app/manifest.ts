import type { MetadataRoute } from "next";

// Colours match the design tokens in globals.css (--color-bg light, --color-accent).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "TrailBlaze",
    short_name: "TrailBlaze",
    description: "AI-powered outdoor guidance for Colorado trails: find a hike, check conditions and ask questions.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    theme_color: "#f5f6f5",
    background_color: "#f5f6f5",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
