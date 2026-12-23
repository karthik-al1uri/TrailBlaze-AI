import type { ReactNode } from "react";
import type { MapLayers } from "./layers";

function A({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline">
      {children}
    </a>
  );
}

/** Credits for the active base map and overlays, plus the trail data sources. Always visible. */
export default function MapAttribution({ layers, className }: { layers: MapLayers; className?: string }) {
  return (
    <p data-testid="map-attribution" className={className}>
      {layers.base === "map" && (
        <>
          © <A href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</A>
        </>
      )}
      {layers.base === "topo" && (
        <>
          © <A href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</A>, SRTM · Style ©{" "}
          <A href="https://opentopomap.org">OpenTopoMap</A>
        </>
      )}
      {layers.base === "satellite" && (
        <>
          Imagery © <A href="https://www.esri.com">Esri</A>, Maxar, Earthstar Geographics
        </>
      )}
      {layers.routes && (
        <>
          {" · "}Routes © <A href="https://hiking.waymarkedtrails.org">Waymarked Trails</A>
        </>
      )}
      {" · "}Trail data: COTREX, USFS, OpenStreetMap, NPS
    </p>
  );
}
