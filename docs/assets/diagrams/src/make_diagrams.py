#!/usr/bin/env python3
"""Generate the architecture diagrams (SVG, standard library only).

Run from anywhere:  python3 docs/assets/diagrams/src/make_diagrams.py
Writes system-overview.svg, rag-pipeline.svg and accounts-and-access.svg
next to this script's parent folder.
"""
import os
from html import escape

OUT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SANS = "'Helvetica Neue', Helvetica, Arial, sans-serif"
SERIF = "'Times New Roman', Times, Georgia, serif"
TITLE, SUB, LABEL, GROUP, CAPTION = 18, 13, 13, 20, 20
BOLD_K, REG_K = 0.6, 0.6  # conservative average glyph width / font size
LH = 18  # subtitle line height


class Fig:
    def __init__(self, name, w, h):
        self.name, self.w, self.h = name, w, h
        self.body = []

    def _fit(self, text, size, k, avail, what):
        need = len(text) * size * k
        assert need <= avail, f"{self.name}: '{text}' ({what}) needs {need:.0f}px, has {avail:.0f}px"

    def group(self, x, y, w, h, label, dash="7 5"):
        self.body.append(
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="none" stroke="#000" '
            f'stroke-width="1.5" stroke-dasharray="{dash}"/>')
        self._fit(label, GROUP, BOLD_K, w - 24, "group label")
        self.body.append(
            f'<text x="{x + 12}" y="{y + 28}" font-size="{GROUP}" font-weight="700">{escape(label)}</text>')

    def box(self, x, y, w, h, title, subs=()):
        self.body.append(
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="#fff" '
            f'stroke="#000" stroke-width="1.5"/>')
        self._fit(title, TITLE, BOLD_K, w - 24, "title")
        for s in subs:
            self._fit(s, SUB, REG_K, w - 24, "subtitle")
        block = 22 + LH * len(subs)
        top = y + (h - block) / 2
        cx = x + w / 2
        self.body.append(
            f'<text x="{cx}" y="{top + 17:.1f}" font-size="{TITLE}" font-weight="700" '
            f'text-anchor="middle">{escape(title)}</text>')
        for i, s in enumerate(subs):
            self.body.append(
                f'<text x="{cx}" y="{top + 22 + LH * i + 13:.1f}" font-size="{SUB}" '
                f'text-anchor="middle" fill="#222">{escape(s)}</text>')

    def arrow(self, pts):
        d = " ".join(("M" if i == 0 else "L") + f"{px},{py}" for i, (px, py) in enumerate(pts))
        self.body.append(
            f'<path d="{d}" fill="none" stroke="#000" stroke-width="1.5" marker-end="url(#h)"/>')

    def label(self, x, y, lines, anchor="middle", maxw=None):
        if isinstance(lines, str):
            lines = [lines]
        for i, s in enumerate(lines):
            self._fit(s, LABEL, REG_K, maxw or 10**6, "edge label")
            yy = y - LH * (len(lines) - 1 - i)
            self.body.append(
                f'<text x="{x}" y="{yy}" font-size="{LABEL}" text-anchor="{anchor}" '
                f'fill="#000" stroke="#fff" stroke-width="4" paint-order="stroke">{escape(s)}</text>')

    def caption(self, x, y, text, maxw):
        self._fit(text, CAPTION, 0.5, maxw, "caption")
        self.body.append(
            f'<text x="{x}" y="{y}" font-size="{CAPTION}" font-family="{SERIF}">{escape(text)}</text>')

    def save(self):
        svg = (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.w}" height="{self.h}" '
            f'viewBox="0 0 {self.w} {self.h}" font-family="{SANS}" role="img" aria-label="{escape(self.name)}">\n'
            '<defs><marker id="h" viewBox="0 0 9 7" refX="9" refY="3.5" markerWidth="9" markerHeight="7" '
            'markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L9,3.5 L0,7 z" fill="#000"/></marker></defs>\n'
            f'<rect x="0" y="0" width="{self.w}" height="{self.h}" fill="#fff"/>\n'
            + "\n".join(self.body) + "\n</svg>\n")
        with open(os.path.join(OUT, self.name + ".svg"), "w") as f:
            f.write(svg)


def hflow(f, boxes_x, y, w, h):
    """Arrows between consecutive boxes of one row."""
    for a, b in zip(boxes_x, boxes_x[1:]):
        f.arrow([(a + w, y + h // 2), (b, y + h // 2)])


# --------------------------------------------------------------------------
def system_overview():
    W, H, G, P, M = 210, 84, 44, 24, 40
    cx = [M + P + i * (W + G) for i in range(5)]
    gw = 2 * P + 5 * W + 4 * G
    f = Fig("system-overview", gw + 2 * M, 840)
    # Part A
    f.group(M, 30, gw, 280, "Part A: Offline data pipeline")
    r1, r2 = 78, 202
    f.box(cx[0], r1, W, H, "Source loaders", ["COTREX, USFS,", "OpenStreetMap, NPS"])
    f.box(cx[1], r1, W, H, "Normalize", ["deduplicate,", "stable trail IDs"])
    f.box(cx[2], r1, W, H, "MongoDB", ["trails, routes,", "geometry, locations"])
    f.box(cx[3], r1, W, H, "Embeddings", ["one vector per trail", "text-embedding-3-small"][:2])
    f.box(cx[4], r1, W, H, "FAISS index", ["vector search", "over all trails"])
    hflow(f, cx[:5], r1, W, H)
    f.box(cx[1], r2, W, H, "Offline extras", ["wildlife alerts, photos", "computed ahead of time"])
    f.arrow([(cx[1] + W, r2 + H // 2), (cx[2] + 40, r2 + H // 2), (cx[2] + 40, r1 + H)])
    f.label(cx[2] + 48, r2 + 8, "stored", "start")
    # Part B
    by = 430
    f.group(M, by, gw, 346, "Part B: Request time")
    b1 = 478
    f.box(cx[0], b1, W, H, "Browser app", ["Next.js, map,", "search and Ask AI"])
    f.box(cx[1], b1, W, H, "API", ["FastAPI, sign-in check,", "rate limits"])
    f.box(cx[2], b1, W, H, "AI pipeline", ["LangGraph: route,", "retrieve, answer"])
    f.box(cx[3], b1, W, H, "Answer", ["grounded in trail data", "shown in the app"])
    hflow(f, cx[:4], b1, W, H)
    # live data group
    lx, ly = cx[1] - 14, 600
    f.group(lx, ly, cx[3] + W + 14 - lx, 152, "Live data")
    l1 = 644
    f.box(cx[1], l1, W, H, "Weather", ["current forecasts"])
    f.box(cx[2], l1, W, H, "NPS alerts", ["park alerts"])
    f.box(cx[3], l1, W, H, "Isochrones", ["drive-time areas"])
    f.arrow([(cx[1] + W // 2, b1 + H), (cx[1] + W // 2, ly)])
    f.label(cx[1] + W // 2 + 8, 592, "live requests", "start")
    # cross-part arrows
    mid_m, mid_a = cx[2] + W // 2, cx[1] + W // 2
    f.arrow([(mid_m, r1 + H), (mid_m, 350), (mid_a, 350), (mid_a, b1)])
    f.label((mid_m + mid_a) / 2, 343, "trail data")
    mid_f = cx[4] + W // 2
    arr = cx[2] + W // 2 + 60
    f.arrow([(mid_f, r1 + H), (mid_f, 395), (arr, 395), (arr, b1)])
    f.label((mid_f + arr) / 2, 388, "index")
    f.caption(M, 818, "Figure 1: System overview. Part A builds the trail data and the search index "
              "ahead of time; Part B answers each request.", gw)
    f.save()


# --------------------------------------------------------------------------
def rag_pipeline():
    W, H, G, P, M = 200, 84, 100, 24, 40
    cx = [M + P + i * (W + G) for i in range(5)]
    gw = 2 * P + 5 * W + 4 * G
    f = Fig("rag-pipeline", gw + 2 * M, 560)
    f.group(M, 30, gw, 156, "Part A: Guards before the graph")
    r1 = 78
    f.box(cx[0], r1, W, H, "AI access gate", ["AI access must be", "enabled for the user"])
    f.box(cx[1], r1, W, H, "Rate limits", ["per IP, per minute", "and day; global cap"])
    f.box(cx[2], r1, W, H, "Daily quota", ["per user, default 30", "questions a day"])
    f.box(cx[3], r1, W, H, "Unavailable", ["honest 503 reply,", "never a made-up answer"])
    hflow(f, cx[:4], r1, W, H)
    ym = r1 + H // 2
    f.label(cx[0] + W + G / 2, ym - 8, ["passed"], maxw=G)
    f.label(cx[1] + W + G / 2, ym - 8, ["within", "limits"], maxw=G)
    f.label(cx[2] + W + G / 2, ym - 8, ["AI not", "ready"], maxw=G)
    by = 260
    f.group(M, by, gw, 230, "Part B: The graph")
    b1 = 340
    names = [
        ("Router", ["picks trail, weather,", "park or both"]),
        ("Retrieval", ["FAISS, place-aware,", "25 mile radius"]),
        ("Weather agent", ["live forecast", "for the area"]),
        ("Answer synthesis", ["the chat model writes", "the grounded answer"]),
        ("Quality checks", ["run after the graph", "in the chat route"]),
    ]
    for x, (t, s) in zip(cx, names):
        f.box(x, b1, W, H, t, s)
    hflow(f, cx, b1, W, H)
    yb = b1 + H // 2
    f.label(cx[0] + W + G / 2, yb - 8, ["trail, park", "or both"], maxw=G)
    f.label(cx[1] + W + G / 2, yb - 8, ["combined", "or park"], maxw=G)
    # cross-part arrow
    q = cx[2] + W // 2
    r = cx[0] + W // 2
    re = cx[0] + W - 24  # entry point right of the group label
    f.arrow([(q, r1 + H), (q, 225), (re, 225), (re, b1)])
    f.label((q + re) / 2, 218, "allowed")
    # router -> weather (below)
    f.arrow([(r, b1 + H), (r, 458), (cx[2] + W // 2, 458), (cx[2] + W // 2, b1 + H)])
    f.label((r + cx[2] + W // 2) / 2, 451, "weather only")
    # retrieval -> synthesis (above)
    a, b = cx[1] + W // 2, cx[3] + W // 2
    f.arrow([(a, b1), (a, 314), (b, 314), (b, b1)])
    f.label((a + b) / 2, 307, "trail only")
    f.caption(M, 530, "Figure 2: Question pipeline. Guards run first; the graph routes each question "
              "through retrieval, weather and answer synthesis.", gw)
    f.save()


# --------------------------------------------------------------------------
def accounts():
    W, G, P, M = 270, 70, 24, 40
    cx = [M + P + i * (W + G) for i in range(4)]
    gw = 2 * P + 4 * W + 3 * G
    f = Fig("accounts-and-access", gw + 2 * M, 530)
    H = 84
    f.group(M, 30, gw, 156, "Part A: Sign-in")
    r1 = 78
    f.box(cx[0], r1, W, H, "Google sign-in", ["popup, Google accounts only"])
    f.box(cx[1], r1, W, H, "ID token", ["issued at sign-in,", "sent with each request"])
    f.box(cx[2], r1, W, H, "Token check", ["backend verifies signature,", "audience, issuer, provider"])
    f.box(cx[3], r1, W, H, "User record", ["created on first sign-in;", "AI access off by default"])
    hflow(f, cx, r1, W, H)
    by, b1, BH = 260, 308, 130
    f.group(M, by, gw, 202, "Part B: Access levels")
    f.box(cx[0], b1, W, BH, "Open", ["Browse and search trails", "Trail details", "Report a problem"])
    f.box(cx[1], b1, W, BH, "Signed in", ["Reviews, condition reports", "AI answer feedback", "Request AI access"])
    f.box(cx[2], b1, W, BH, "AI enabled", ["Ask AI", "Itinerary builder", "Set by the admin"])
    f.box(cx[3], b1, W, BH, "Admin", ["Dashboard", "Verified email on", "the admin allowlist"])
    ym = b1 + BH // 2
    f.arrow([(cx[0] + W, ym), (cx[1], ym)])
    f.label(cx[0] + W + G / 2, ym - 8, "sign in", maxw=G)
    f.arrow([(cx[1] + W, ym), (cx[2], ym)])
    f.label(cx[1] + W + G / 2, ym - 8, ["admin", "enables"], maxw=G)
    q = cx[2] + W // 2
    s = cx[1] + W // 2
    f.arrow([(q, r1 + H), (q, 225), (s, 225), (s, b1)])
    f.label((q + s) / 2, 218, "valid token")
    f.caption(M, 502, "Figure 3: Accounts and access. A verified Google token identifies the user; "
              "four levels control what each person can do.", gw)
    f.save()


if __name__ == "__main__":
    system_overview()
    rag_pipeline()
    accounts()
    print("wrote 3 SVGs to", OUT)
