"use client";

import { useEffect, useState } from "react";
import { Mountain, MapPin, Ruler, CloudSun } from "lucide-react";
import { fetchPhotos, type TrailReference } from "@/lib/api";

function getDiffStyle(d?: string) {
  switch (d) {
    case "easy": return { bg: "bg-green-50", text: "text-green-700", dot: "bg-green-500" };
    case "moderate": return { bg: "bg-amber-50", text: "text-amber-700", dot: "bg-amber-500" };
    case "hard": return { bg: "bg-red-50", text: "text-red-700", dot: "bg-red-500" };
    default: return { bg: "bg-gray-50", text: "text-gray-600", dot: "bg-gray-400" };
  }
}

interface TrailCardsProps {
  trails: TrailReference[];
  weatherContext?: string;
  title?: string;
  onTrailClick?: (trail: TrailReference) => void;
}

export default function TrailCards({ trails, weatherContext, title, onTrailClick }: TrailCardsProps) {
  const [photos, setPhotos] = useState<Record<string, string>>({});

  useEffect(() => {
    // Only fetch photos for the first 10 to avoid overloading
    const toFetch = trails.slice(0, 10);
    toFetch.forEach((t) => {
      if (photos[t.name]) return;
      fetchPhotos(t.name, t.nearby_city || "")
        .then((res) => {
          if (res.photos.length > 0) {
            setPhotos((prev) => ({ ...prev, [t.name]: res.photos[0].thumb_url }));
          }
        })
        .catch(() => {});
    });
  }, [trails]);

  if (trails.length === 0) return null;

  return (
    <div className="bg-white">
      {/* Weather banner */}
      {weatherContext && (
        <div className="px-4 py-2.5 bg-gradient-to-r from-sky-50 to-blue-50 border-b border-sky-100 flex items-start gap-2">
          <CloudSun className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
          <p className="text-xs text-sky-800 leading-relaxed line-clamp-2">{weatherContext}</p>
        </div>
      )}

      {/* Trail cards */}
      <div className="px-3 py-2">
        {title && (
          <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-2 px-1">
            {title}
          </p>
        )}
        <div className="space-y-1.5">
          {trails.map((t, i) => {
            const diff = getDiffStyle(t.difficulty);
            const photoUrl = photos[t.name];
            return (
              <div
                key={`${t.name}-${i}`}
                onClick={() => onTrailClick?.(t)}
                className="flex gap-2.5 bg-white rounded-xl p-2 border border-gray-100 cursor-pointer hover:shadow-md hover:border-emerald-200 transition-all group"
              >
                {/* Photo */}
                <div className="w-[72px] h-[72px] rounded-lg overflow-hidden shrink-0 bg-gradient-to-br from-emerald-500 to-emerald-700 flex items-center justify-center">
                  {photoUrl ? (
                    <img
                      src={photoUrl}
                      alt={t.name}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = "none";
                      }}
                    />
                  ) : (
                    <Mountain className="w-5 h-5 text-white/80" />
                  )}
                </div>

                {/* Details */}
                <div className="flex-1 min-w-0 py-0.5">
                  <h3 className="text-[13px] font-semibold text-gray-800 truncate group-hover:text-emerald-700 transition-colors">
                    {t.name}
                  </h3>
                  {(t.location || t.nearby_city) && (
                    <div className="flex items-center gap-1 mt-0.5">
                      <MapPin className="w-3 h-3 text-gray-400" />
                      <span className="text-[10px] text-gray-400 truncate">
                        {t.nearby_city || t.location}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${diff.bg} ${diff.text}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${diff.dot}`} />
                      {t.difficulty || "Unknown"}
                    </span>
                    {t.length_miles && (
                      <span className="inline-flex items-center gap-0.5 text-[10px] text-gray-500">
                        <Ruler className="w-3 h-3" />
                        {t.length_miles} mi
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
