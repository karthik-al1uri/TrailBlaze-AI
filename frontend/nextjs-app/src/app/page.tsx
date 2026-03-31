"use client";

import { useState, useEffect, useCallback } from "react";
import dynamic from "next/dynamic";
import ChatPanel from "@/components/ChatPanel";
import TrailCards from "@/components/TrailCards";
import TrailDetail from "@/components/TrailDetail";
import ClusterDrawer from "@/components/ClusterDrawer";
import { MessageSquare, X, Mountain, Search, MapPin } from "lucide-react";
import { fetchFeaturedTrails, fetchTrailsByRegion, type TrailReference, type MapTrail } from "@/lib/api";

const TrailMap = dynamic(() => import("@/components/TrailMap"), { ssr: false });

export default function Home() {
  const [highlightedTrails, setHighlightedTrails] = useState<TrailReference[]>([]);
  const [featuredTrails, setFeaturedTrails] = useState<MapTrail[]>([]);
  const [selectedTrail, setSelectedTrail] = useState<MapTrail | null>(null);
  const [clusterTrails, setClusterTrails] = useState<MapTrail[] | null>(null);
  const [weatherContext, setWeatherContext] = useState<string | undefined>();
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [chatOpen, setChatOpen] = useState(false);
  const [filterDifficulty, setFilterDifficulty] = useState<string | undefined>();
  const [searchQuery, setSearchQuery] = useState("");
  const [drawerTrails, setDrawerTrails] = useState<MapTrail[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeRegion, setActiveRegion] = useState<string | null>(null);
  const [mapBounds, setMapBounds] = useState<[[number, number], [number, number]] | null>(null);

  const REGION_BOUNDS: Record<string, [[number, number], [number, number]]> = {
    "Rocky Mountains":   [[40.1, -105.9], [40.7, -105.4]],
    "Boulder":           [[39.9, -105.4], [40.1, -105.0]],
    "Denver Foothills":  [[39.6, -105.3], [39.9, -104.9]],
    "Colorado Springs":  [[38.7, -105.0], [39.0, -104.6]],
    "Aspen":             [[39.0, -107.0], [39.3, -106.6]],
    "Telluride":         [[37.8, -108.0], [38.0, -107.6]],
    "Steamboat Springs": [[40.4, -107.0], [40.6, -106.6]],
  };

  // Load ALL trails on mount and when filter changes
  useEffect(() => {
    fetchFeaturedTrails(10000, filterDifficulty)
      .then((res) => setFeaturedTrails(res.trails))
      .catch(() => {});
  }, [filterDifficulty]);

  const handleTrailsReferenced = (trails: TrailReference[], weather?: string) => {
    setHighlightedTrails(trails);
    setWeatherContext(weather);
    setSelectedTrail(null);
    setClusterTrails(null);
  };

  // When a trail card in the sidebar is clicked
  const handleCardClick = useCallback((trail: TrailReference) => {
    const mapTrail = featuredTrails.find(
      (ft) => ft.name.toLowerCase() === trail.name.toLowerCase()
    );
    if (mapTrail) {
      setSelectedTrail(mapTrail);
    } else {
      setSelectedTrail({
        name: trail.name,
        difficulty: trail.difficulty,
        length_miles: trail.length_miles,
        location: trail.location,
        nearby_city: trail.nearby_city,
        review_count: 0,
      });
    }
  }, [featuredTrails]);

  // When a pin is clicked on the map
  const handleMapPinClick = useCallback((trail: MapTrail) => {
    setSelectedTrail(trail);
  }, []);

  // When a cluster is clicked on the map — show drawer for small, sidebar for large
  const handleClusterClick = useCallback((trails: MapTrail[]) => {
    if (trails.length <= 5) {
      setDrawerTrails(trails);
      setDrawerOpen(true);
    } else {
      setClusterTrails(trails);
      setSelectedTrail(null);
    }
  }, []);

  const handleRegionClick = async (region: string) => {
    if (activeRegion === region) {
      setActiveRegion(null);
      setMapBounds([[37.0, -109.1], [41.0, -102.0]]);
      fetchFeaturedTrails(10000, filterDifficulty)
        .then((res) => setFeaturedTrails(res.trails))
        .catch(() => {});
    } else {
      setActiveRegion(region);
      setMapBounds(REGION_BOUNDS[region]);
      try {
        const trails = await fetchTrailsByRegion(
          region,
          filterDifficulty || undefined,
          undefined,
          200
        );
        setFeaturedTrails(trails.map((t) => ({
          name: t.name,
          difficulty: t.difficulty,
          length_miles: t.length_miles,
          elevation_gain_ft: t.elevation_gain_ft,
          manager: t.manager,
          review_count: 0,
        })));
      } catch (err) {
        console.error("Failed to fetch region trails:", err);
      }
    }
    setClusterTrails(null);
  };

  // The trails to display in sidebar
  const sidebarTrails = clusterTrails
    ? clusterTrails
    : searchQuery
      ? featuredTrails.filter((t) =>
          t.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
          (t.nearby_city || "").toLowerCase().includes(searchQuery.toLowerCase())
        )
      : featuredTrails;

  const sidebarTitle = clusterTrails
    ? `${clusterTrails.length} Trails in Area`
    : "All Trails";

  return (
    <div className="h-screen flex relative overflow-hidden">
      {/* Left Sidebar — Trail Browse */}
      <div className="w-[360px] h-full flex flex-col bg-white border-r border-gray-200 z-10 shrink-0 hidden md:flex">
        {/* Header */}
        <div className="px-4 py-3 bg-gradient-to-r from-emerald-800 to-emerald-700 flex items-center gap-3">
          <Mountain className="w-6 h-6 text-amber-400" />
          <div className="flex-1">
            <h1 className="text-lg font-bold text-white leading-tight">TrailBlaze AI</h1>
            <p className="text-[11px] text-emerald-200">Colorado Trail Explorer</p>
          </div>
          <button
            onClick={() => setChatOpen(!chatOpen)}
            className={`p-2 rounded-lg transition-colors ${chatOpen ? "bg-white/20 text-white" : "bg-white/10 text-emerald-200 hover:bg-white/20 hover:text-white"}`}
            title="AI Assistant"
          >
            <MessageSquare className="w-5 h-5" />
          </button>
        </div>

        {/* Browse by Region */}
        <div className="px-3 pt-2.5 pb-1 border-b border-gray-100">
          <p className="text-[10px] text-gray-400 uppercase tracking-wider mb-1.5">Browse by Region</p>
          <div className="flex flex-wrap gap-1.5 pb-1.5">
            {Object.keys(REGION_BOUNDS).map((region) => (
              <button
                key={region}
                onClick={() => handleRegionClick(region)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors border cursor-pointer ${
                  activeRegion === region
                    ? "bg-emerald-700 border-emerald-700 text-white"
                    : "bg-transparent border-gray-300 text-gray-500 hover:border-emerald-600 hover:text-emerald-700"
                }`}
              >
                {region}
              </button>
            ))}
          </div>
        </div>

        {/* Search + Filters */}
        <div className="px-3 py-2.5 border-b border-gray-100 space-y-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              placeholder="Search trails..."
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setClusterTrails(null); }}
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-transparent bg-gray-50"
            />
          </div>
          <div className="flex gap-1.5">
            {[
              { label: "All", value: undefined },
              { label: "Easy", value: "easy" },
              { label: "Moderate", value: "moderate" },
              { label: "Hard", value: "hard" },
            ].map((f) => (
              <button
                key={f.label}
                onClick={() => { setFilterDifficulty(f.value); setClusterTrails(null); }}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                  filterDifficulty === f.value
                    ? "bg-emerald-700 text-white"
                    : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {/* Cluster indicator + trail count */}
        <div className="px-4 py-2 text-[11px] font-medium text-gray-400 uppercase tracking-wider bg-gray-50/50 flex items-center justify-between">
          <span>{sidebarTrails.length} trails {clusterTrails ? "in cluster" : "found"}</span>
          {clusterTrails && (
            <button
              onClick={() => setClusterTrails(null)}
              className="text-emerald-600 hover:text-emerald-700 font-semibold normal-case text-[11px]"
            >
              Show all
            </button>
          )}
        </div>

        {/* Trail List */}
        <div className="flex-1 overflow-y-auto">
          {highlightedTrails.length > 0 && !clusterTrails && (
            <div className="border-b-2 border-emerald-100">
              <TrailCards
                trails={highlightedTrails}
                weatherContext={weatherContext}
                title="AI Recommendations"
                onTrailClick={handleCardClick}
              />
            </div>
          )}
          <TrailCards
            trails={sidebarTrails.map((t) => ({
              name: t.name,
              difficulty: t.difficulty,
              length_miles: t.length_miles,
              location: t.location,
              nearby_city: t.nearby_city,
            }))}
            title={sidebarTitle}
            onTrailClick={handleCardClick}
          />
        </div>
      </div>

      {/* Map — takes remaining space */}
      <div className="flex-1 h-full relative">
        <TrailMap
          featuredTrails={featuredTrails}
          selectedTrail={selectedTrail}
          highlightedTrails={highlightedTrails}
          onTrailClick={handleMapPinClick}
          onClusterClick={handleClusterClick}
          mapBounds={mapBounds}
        />
      </div>

      {/* Trail Detail Panel — slides in from right when a trail is selected */}
      {selectedTrail && (
        <TrailDetail
          trail={selectedTrail}
          onClose={() => setSelectedTrail(null)}
          onTrailClick={(t) => setSelectedTrail(t)}
        />
      )}

      {/* Floating Chat Panel — fixed position so it's always on top */}
      {chatOpen && (
        <div
          className="fixed bottom-4 w-[380px] h-[540px] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden border border-gray-200"
          style={{ zIndex: 9999, right: selectedTrail ? "356px" : "16px" }}
        >
          <div className="flex items-center justify-between px-3 py-2.5 bg-gradient-to-r from-emerald-700 to-emerald-600 shrink-0">
            <span className="text-sm font-semibold text-white flex items-center gap-2">
              <MessageSquare className="w-4 h-4" /> AI Trail Assistant
            </span>
            <button onClick={() => setChatOpen(false)} className="p-1 rounded hover:bg-white/20 text-white transition-colors">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 min-h-0">
            <ChatPanel
              onTrailsReferenced={handleTrailsReferenced}
              sessionId={sessionId}
              onSessionCreated={setSessionId}
            />
          </div>
        </div>
      )}
      {/* Cluster Drawer for small clusters */}
      <ClusterDrawer
        trails={drawerTrails}
        isOpen={drawerOpen}
        onTrailSelect={(trail) => {
          setSelectedTrail(trail);
          setDrawerOpen(false);
        }}
        onClose={() => setDrawerOpen(false)}
      />
    </div>
  );
}
