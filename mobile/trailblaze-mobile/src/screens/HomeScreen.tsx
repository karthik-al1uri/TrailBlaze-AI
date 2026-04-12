import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { fetchFeaturedTrails, type MapTrail } from "../api/client";

interface HomeScreenProps {
  onTrailPress?: (trail: MapTrail) => void;
  onNavigateToMap?: () => void;
}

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

export default function HomeScreen({ onTrailPress, onNavigateToMap }: HomeScreenProps) {
  const [trails, setTrails] = useState<MapTrail[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchFeaturedTrails(50)
      .then((res) => setTrails(res.trails))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const renderTrail = ({ item }: { item: MapTrail }) => (
    <TouchableOpacity
      style={styles.card}
      onPress={() => onTrailPress?.(item)}
      activeOpacity={0.7}
    >
      <View style={[styles.diffDot, { backgroundColor: getDiffColor(item.difficulty) }]} />
      <View style={styles.cardContent}>
        <Text style={styles.trailName} numberOfLines={1}>
          {item.name}
        </Text>
        <Text style={styles.trailMeta}>
          {item.difficulty ? item.difficulty.charAt(0).toUpperCase() + item.difficulty.slice(1) : "Unknown"}
          {item.length_miles ? ` · ${item.length_miles} mi` : ""}
          {item.nearby_city ? ` · ${item.nearby_city}` : ""}
        </Text>
        {item.trailblaze_score != null && (
          <Text style={styles.score}>⭐ {item.trailblaze_score.toFixed(1)} TrailBlaze</Text>
        )}
      </View>
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>TrailBlaze AI</Text>
        <Text style={styles.headerSub}>Colorado Trail Explorer</Text>
      </View>
      {loading ? (
        <ActivityIndicator size="large" color="#16a34a" style={{ marginTop: 40 }} />
      ) : (
        <FlatList
          data={trails}
          keyExtractor={(item, index) => `${item.name}-${index}`}
          renderItem={renderTrail}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f8fafc" },
  header: {
    backgroundColor: "#166534",
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  headerTitle: { color: "#fff", fontSize: 22, fontWeight: "800" },
  headerSub: { color: "#bbf7d0", fontSize: 12, marginTop: 2 },
  list: { padding: 12 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 2,
  },
  diffDot: { width: 10, height: 10, borderRadius: 5, marginRight: 12 },
  cardContent: { flex: 1 },
  trailName: { fontSize: 14, fontWeight: "600", color: "#1e293b" },
  trailMeta: { fontSize: 11, color: "#64748b", marginTop: 2 },
  score: { fontSize: 10, color: "#4f46e5", fontWeight: "600", marginTop: 4 },
});
