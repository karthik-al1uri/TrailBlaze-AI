#!/bin/bash
# TrailBlaze AI — Full Feature Test Suite
# Uses curl --max-time 15 for each test (macOS compatible)

B="http://localhost:8000"
F="http://localhost:3000"
PASS=0
FAIL=0
SKIP=0

pass() { echo "✅ PASSED — $1"; PASS=$((PASS+1)); }
fail() { echo "❌ FAILED — $1"; FAIL=$((FAIL+1)); }
skip() { echo "⚠️  SKIPPED — $1"; SKIP=$((SKIP+1)); }

echo ""
echo "═══════════════════════════════════════════════════"
echo "      TrailBlaze AI — Full Feature Test Suite"
echo "═══════════════════════════════════════════════════"
echo ""

# Pre-check
echo "[PRE] Checking backend..."
curl -sf --max-time 5 "$B/health" > /dev/null 2>&1
if [ $? -ne 0 ]; then echo "❌ Backend not reachable. Aborting."; exit 1; fi
echo "[PRE] Checking frontend..."
curl -sf --max-time 5 "$F" > /dev/null 2>&1
if [ $? -ne 0 ]; then echo "❌ Frontend not reachable. Aborting."; exit 1; fi
echo "[PRE] Both servers OK ✓"
echo ""

# ── Test 1: Health ──
echo -n " 1. Health Check:                  "
R=$(curl -sf --max-time 15 "$B/health" 2>&1)
if echo "$R" | grep -q "healthy"; then pass "status=healthy"
else fail "no healthy response"; fi

# ── Test 2: Trail List ──
echo -n " 2. Trail List:                    "
R=$(curl -sf --max-time 15 "$B/api/trails?limit=2" 2>&1)
if [ $? -eq 0 ] && echo "$R" | grep -q "name"; then pass "returned trails"
else fail "empty or error"; fi

# ── Test 3: Featured Trails ──
echo -n " 3. Featured Trails:               "
R=$(curl -sf --max-time 15 "$B/api/trails/featured?limit=3" 2>&1)
if echo "$R" | grep -q "trails"; then pass "OK"
else fail "missing 'trails' key"; fi

# ── Test 4: Trail Search ──
echo -n " 4. Trail Search (/search/boulder):"
R=$(curl -sf --max-time 15 "$B/api/trails/search/boulder" 2>&1)
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 5: Nearby Trails ──
echo -n " 5. Nearby Trails:                 "
curl -sf --max-time 15 "$B/api/trails/nearby?lat=40.01&lng=-105.27&radius=10" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 6: Weather ──
echo -n " 6. Weather:                       "
curl -sf --max-time 15 "$B/api/weather?lat=40.01&lng=-105.27" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 7: Review Summary ──
echo -n " 7. Review Summary (Bear Peak):    "
curl -sf --max-time 15 "$B/api/reviews/Bear%20Peak/summary" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 8: Trail Reviews ──
echo -n " 8. Trail Reviews (Bear Peak):     "
curl -sf --max-time 15 "$B/api/reviews/Bear%20Peak" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 9: Photos ──
echo -n " 9. Photos:                        "
curl -sf --max-time 15 "$B/api/photos?name=Bear+Peak&location=Boulder" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 10: NPS Alerts ──
echo -n "10. NPS Alerts:                    "
curl -sf --max-time 15 "$B/api/nps/alerts" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 11: Isochrone ──
echo -n "11. Isochrone:                     "
R=$(curl -sf --max-time 15 "$B/api/isochrone/?lat=40.01&lng=-105.27&duration=30" 2>&1)
if echo "$R" | grep -q "polygon"; then pass "got polygon"
else fail "missing polygon"; fi

# ── Test 12: AI Chat ──
echo -n "12. AI Chat:                       "
R=$(curl -sf --max-time 15 -X POST "$B/api/chat" \
  -H "Content-Type: application/json" \
  -d '{"query":"easy hike near Boulder"}' 2>&1)
if echo "$R" | grep -qi "answer\|trail\|hike"; then pass "got AI answer"
else fail "no answer in response"; fi

# ── Test 13: Crowd Prediction ──
echo -n "13. Crowd Prediction:              "
curl -sf --max-time 15 "$B/api/trails/crowd/Bear%20Peak" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 14: Seasonal Heatmap ──
echo -n "14. Seasonal Heatmap:              "
HTTP=$(curl -o /dev/null -sw "%{http_code}" --max-time 15 "$B/api/trails/seasonal/Bear%20Peak" 2>&1)
if [ "$HTTP" = "200" ]; then pass "OK"
elif [ "$HTTP" = "502" ]; then fail "502 — MongoDB cursor bug (known issue)"
else fail "HTTP $HTTP"; fi

# ── Test 15: TrailBlaze Score ──
echo -n "15. TrailBlaze Score:              "
R=$(curl -sf --max-time 15 "$B/api/trails/featured?limit=1" 2>&1)
if echo "$R" | grep -q "trailblaze_score"; then
  SC=$(echo "$R" | python3 -c "import sys,json;t=json.load(sys.stdin)['trails'][0];print(t.get('trailblaze_score','N/A'))" 2>/dev/null)
  pass "score=$SC"
else fail "missing trailblaze_score"; fi

# ── Test 16: Surprise Trail ──
echo -n "16. Surprise Trail:                "
HTTP=$(curl -o /dev/null -sw "%{http_code}" --max-time 15 "$B/api/trails/surprise" 2>&1)
if [ "$HTTP" = "200" ]; then pass "OK"
elif [ "$HTTP" = "422" ]; then fail "422 — route ordering: /{fid} catches 'surprise'"
else fail "HTTP $HTTP"; fi

# ── Test 17: By Region ──
echo -n "17. Trails By Region (Boulder):    "
curl -sf --max-time 15 "$B/api/trails/by-region/Boulder?limit=3" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 18: Sun Data ──
echo -n "18. Sun Data:                      "
curl -sf --max-time 15 "$B/api/sun?lat=40.01&lng=-105.27" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 19: Trail Narration ──
echo -n "19. Trail Narration:               "
curl -sf --max-time 15 -X POST "$B/api/trails/narrate" \
  -H "Content-Type: application/json" \
  -d '{"trail_name":"Bear Peak"}' > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 20: Geometry ──
echo -n "20. Geometry:                      "
curl -sf --max-time 15 "$B/api/geometry?names=Bear+Peak" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 21: GPX Export ──
echo -n "21. GPX Export:                    "
HTTP=$(curl -o /dev/null -sw "%{http_code}" --max-time 15 "$B/api/geometry/gpx?names=Bear+Peak" 2>&1)
if [ "$HTTP" = "200" ]; then pass "OK"
elif [ "$HTTP" = "404" ]; then skip "404 — no geometry data for Bear Peak"
else fail "HTTP $HTTP"; fi

# ── Test 22: GPX Data (inline viewer) ──
echo -n "22. GPX Data (inline viewer):      "
HTTP=$(curl -o /dev/null -sw "%{http_code}" --max-time 15 "$B/api/geometry/gpx-data?names=Bear+Peak" 2>&1)
if [ "$HTTP" = "200" ]; then pass "OK"
elif [ "$HTTP" = "404" ]; then skip "404 — no geometry data for Bear Peak"
else fail "HTTP $HTTP"; fi

# ── Test 23: Trailheads ──
echo -n "23. Trailheads:                    "
curl -sf --max-time 15 "$B/api/trailheads?limit=2" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 24: Sessions POST ──
echo -n "24. Sessions (POST create):        "
curl -sf --max-time 15 -X POST "$B/api/sessions" \
  -H "Content-Type: application/json" -d '{}' > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 25: Itineraries ──
echo -n "25. Itineraries List:              "
curl -sf --max-time 15 "$B/api/itineraries" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 26: Itinerary Generate ──
echo -n "26. Itinerary Generate:            "
curl -sf --max-time 15 -X POST "$B/api/itineraries/generate" \
  -H "Content-Type: application/json" -d '{"days":2}' > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 27: Conditions ──
echo -n "27. Conditions (Bear Peak):        "
curl -sf --max-time 15 "$B/api/conditions/Bear%20Peak" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 28: Best Day ──
echo -n "28. Best Day:                      "
curl -sf --max-time 15 "$B/api/trails/best-day/Bear%20Peak" > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 29: Condition Report ──
echo -n "29. Condition Report POST:         "
curl -sf --max-time 15 -X POST "$B/api/conditions/report" \
  -H "Content-Type: application/json" \
  -d '{"trail_name":"Bear Peak","condition":"Clear","notes":"automated test"}' > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 30: Reviews POST ──
echo -n "30. Reviews POST (create):         "
curl -sf --max-time 15 -X POST "$B/api/reviews" \
  -H "Content-Type: application/json" \
  -d '{"trail_name":"Bear Peak","rating":5,"review_text":"Great!","user":"test"}' > /dev/null 2>&1
if [ $? -eq 0 ]; then pass "OK"
else fail "HTTP error"; fi

# ── Test 31: OpenAPI Docs ──
echo -n "31. OpenAPI Docs (/docs):          "
R=$(curl -sf --max-time 15 "$B/docs" 2>&1)
if echo "$R" | grep -qi "swagger"; then pass "Swagger UI served"
else fail "no swagger"; fi

# ── Test 32: Trail by FID ──
echo -n "32. Trail By FID:                  "
FID=$(curl -sf --max-time 10 "$B/api/trails?limit=1" | python3 -c "import sys,json;d=json.load(sys.stdin);print(d[0].get('cotrex_fid',''))" 2>/dev/null)
if [ -n "$FID" ] && [ "$FID" != "None" ] && [ "$FID" != "" ]; then
  curl -sf --max-time 15 "$B/api/trails/$FID" > /dev/null 2>&1
  if [ $? -eq 0 ]; then pass "FID=$FID"
  else fail "HTTP error for FID=$FID"; fi
else skip "no cotrex_fid in trail data"; fi

# ── Test 33: Trailhead by FID ──
echo -n "33. Trailhead By FID:              "
TH=$(curl -sf --max-time 10 "$B/api/trailheads?limit=1" | python3 -c "import sys,json;d=json.load(sys.stdin);print(d[0].get('cotrex_fid',''))" 2>/dev/null)
if [ -n "$TH" ] && [ "$TH" != "None" ] && [ "$TH" != "" ]; then
  curl -sf --max-time 15 "$B/api/trailheads/$TH" > /dev/null 2>&1
  if [ $? -eq 0 ]; then pass "FID=$TH"
  else fail "HTTP error for FID=$TH"; fi
else skip "no cotrex_fid in trailhead data"; fi

# ── Test 34: Frontend HTML ──
echo -n "34. Frontend HTML:                 "
R=$(curl -sf --max-time 15 "$F" 2>&1)
if echo "$R" | grep -qi "html"; then pass "serves HTML"
else fail "no HTML"; fi

# ── Test 35: Frontend API Proxy ──
echo -n "35. Frontend API Proxy:            "
R=$(curl -sf --max-time 15 "$F/api/trails/featured?limit=1" 2>&1)
if echo "$R" | grep -qi "trails"; then pass "proxy works"
else fail "proxy broken"; fi

# ═══════════════════ SUMMARY ═══════════════════
echo ""
echo "═══════════════════════════════════════════════════"
echo "  ✅ PASSED: $PASS   ❌ FAILED: $FAIL   ⚠️  SKIPPED: $SKIP"
echo "  Total: $((PASS + FAIL + SKIP)) / 35"
echo "═══════════════════════════════════════════════════"
