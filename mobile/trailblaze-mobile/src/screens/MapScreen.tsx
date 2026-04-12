import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, ActivityIndicator } from "react-native";
import MapView, { Marker, Callout } from "react-native-maps";
import { SafeAreaView } from "react-native-safe-area-context";
import { fetchFeaturedTrails, type MapTrail } from "../api/client";

function getDiffColor(d?: string) {
  switch (d?.toLowerCase()) {
    case "easy":
      return "#22c55e";
    case "moderate":
      return "#f59e0b";
    case "hard":
      return "#ef4444";
    default:
      return "#6b7280";
  }
}

interface MapScreenProps {
  onTrailPress?: (trail: MapTrail) => void;
}

export default function MapScreen({ onTrailPress }: MapScreenProps) {
  const [trails, setTrails] = useState<MapTrail[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchFeaturedTrails(500)
      .then((res) => {
        const withCoords = res.trails.filter((t) => t.lat && t.lng);
        setTrails(withCoords);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  // Colorado center
  const initialRegion = {
    latitude: 39.55,
    longitude: -105.78,
    latitudeDelta: 4.0,
    longitudeDelta: 4.0,
  };

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Trail Map</Text>
        <Text style={styles.headerSub}>{trails.length} trails loaded</Text>
      </View>
      <View style={styles.mapContainer}>
        {loading ? (
          <ActivityIndicator size="large" color="#16a34a" style={{ flex: 1 }} />
        ) : (
          <MapView style={styles.map} initialRegion={initialRegion} showsUserLocation>
            {trails.map((trail, i) => (
              <Marker
                key={`${trail.name}-${i}`}
                coordinate={{ latitude: trail.lat!, longitude: trail.lng! }}
                pinColor={getDiffColor(trail.difficulty)}
                onCalloutPress={() => onTrailPress?.(trail)}
              >
                <Callout>
                  <View style={styles.callout}>
                    <Text style={styles.calloutTitle} numberOfLines={1}>
                      {trail.name}
                    </Text>
                    <Text style={styles.calloutMeta}>
                      {trail.difficulty || "Unknown"}
                      {trail.length_miles ? ` · ${trail.length_miles} mi` : ""}
                    </Text>
                  </View>
                </Callout>
              </Marker>
            ))}
          </MapView>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f8fafc" },
  header: {
    backgroundColor: "#166534",
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  headerTitle: { color: "#fff", fontSize: 18, fontWeight: "700" },
  headerSub: { color: "#bbf7d0", fontSize: 11, marginTop: 2 },
  mapContainer: { flex: 1 },
  map: { flex: 1 },
  callout: { width: 180, padding: 4 },
  calloutTitle: { fontSize: 13, fontWeight: "600", color: "#1e293b" },
  calloutMeta: { fontSize: 11, color: "#64748b", marginTop: 2 },
});
