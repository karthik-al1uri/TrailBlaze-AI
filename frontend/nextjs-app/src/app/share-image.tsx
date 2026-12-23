import { ImageResponse } from "next/og";

export const shareImageSize = { width: 1200, height: 630 };

// Colors match the light theme tokens in globals.css. Uses the font bundled with Next (nothing is fetched).
export function shareImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "80px",
          background: "#f5f6f5",
          color: "#17201b",
        }}
      >
        <svg width="140" height="140" viewBox="0 0 64 64">
          <rect width="64" height="64" rx="14" fill="#2d6a4f" />
          <path d="M8 50 26 20l9 14 6-9 15 25z" fill="#ffffff" />
        </svg>
        <div style={{ display: "flex", fontSize: 96, fontWeight: 700, marginTop: 40 }}>TrailBlaze AI</div>
        <div style={{ display: "flex", fontSize: 44, color: "#4f5852", marginTop: 16 }}>
          Find your next Colorado hike. Ask about trails, conditions and weather.
        </div>
        <div style={{ display: "flex", height: 12, width: 220, background: "#2d6a4f", borderRadius: 6, marginTop: 48 }} />
      </div>
    ),
    shareImageSize,
  );
}
