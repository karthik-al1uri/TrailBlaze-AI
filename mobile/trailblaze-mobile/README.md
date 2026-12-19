# TrailBlaze AI — React Native (Expo) Mobile App

A companion mobile client for the TrailBlaze AI platform, connecting to the same FastAPI backend as the Next.js web frontend.

## Prerequisites

- Node.js 18+
- Expo CLI: `npm install -g expo-cli`
- iOS Simulator (macOS) or Android Emulator, or the **Expo Go** app on a physical device

## Setup

```bash
cd mobile/trailblaze-mobile
npm install
```

### Environment Variables

Edit `.env` in this directory:

```
EXPO_PUBLIC_API_URL=http://localhost:8000
```

> **Tip:** If testing on a physical device via Expo Go, replace `localhost` with your machine's local IP (e.g., `http://192.168.1.42:8000`).

## Running

```bash
# Start the backend (from project root)
bash scripts/start.sh

# Start Expo dev server
npx expo start
```

Then press:
- `i` — open in iOS Simulator
- `a` — open in Android Emulator
- Scan the QR code with Expo Go on your phone

## Project Structure

```
mobile/trailblaze-mobile/
├── App.tsx                    # Root component with bottom tab navigation
├── app.json                   # Expo configuration
├── package.json
├── tsconfig.json
├── .env                       # EXPO_PUBLIC_API_URL
├── .gitignore
├── assets/                    # App icons, splash screen
└── src/
    ├── api/
    │   └── client.ts          # API client (fetchFeaturedTrails, sendChat, etc.)
    └── screens/
        ├── HomeScreen.tsx     # Trail list with difficulty badges
        ├── MapScreen.tsx      # react-native-maps with trail pins
        ├── TrailDetailScreen.tsx  # Trail stats and info
        └── ChatScreen.tsx     # AI chat interface (POST /api/chat)
```

## Screens

| Screen | Backend Endpoint | Description |
|--------|-----------------|-------------|
| HomeScreen | `GET /api/trails/featured` | Scrollable trail list with photo thumbnails and difficulty badges |
| MapScreen | `GET /api/trails/featured` | Interactive map with color-coded pins by difficulty |
| TrailDetailScreen | — | Trail stats (difficulty, distance, elevation, score) |
| ChatScreen | `POST /api/chat` | AI-powered trail assistant with session support |

## Notes

- This is a **separate client** — it does not modify the existing Next.js web frontend.
- All API calls point to `EXPO_PUBLIC_API_URL` (same FastAPI backend).
- For Google Maps on Android, add your API key in `app.json` → `android.config.googleMaps.apiKey`.
- For Apple Maps on iOS, no key is needed (default provider).
