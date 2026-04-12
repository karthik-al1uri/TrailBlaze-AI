import React from "react";
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { MapTrail } from "../api/client";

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

interface TrailDetailScreenProps {
  trail: MapTrail;
  onBack: () => void;
}

export default function TrailDetailScreen({ trail, onBack }: TrailDetailScreenProps) {
  const diffColor = getDiffColor(trail.difficulty);

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}>
          <Text style={styles.backText}>← Back</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {trail.name}
        </Text>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Hero gradient placeholder */}
        <View style={styles.hero}>
          <Text style={styles.heroEmoji}>🏔️</Text>
          <Text style={styles.heroName}>{trail.name}</Text>
        </View>

        {/* Quick stats */}
        <View style={styles.statsRow}>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>Difficulty</Text>
            <Text style={[styles.statValue, { color: diffColor }]}>
              {trail.difficulty
                ? trail.difficulty.charAt(0).toUpperCase() + trail.difficulty.slice(1)
                : "Unknown"}
            </Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>Distance</Text>
            <Text style={styles.statValue}>
              {trail.length_miles ? `${trail.length_miles} mi` : "N/A"}
            </Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>Elev. Gain</Text>
            <Text style={styles.statValue}>
              {trail.elevation_gain_ft
                ? `${trail.elevation_gain_ft.toLocaleString()} ft`
                : "N/A"}
            </Text>
          </View>
        </View>

        {/* Info section */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Trail Info</Text>
          {trail.nearby_city && (
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>📍 Near</Text>
              <Text style={styles.infoValue}>{trail.nearby_city}</Text>
            </View>
          )}
          {trail.surface && (
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>🥾 Surface</Text>
              <Text style={styles.infoValue}>{trail.surface}</Text>
            </View>
          )}
          {trail.trailblaze_score != null && (
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>⭐ Score</Text>
              <Text style={[styles.infoValue, { color: "#4f46e5", fontWeight: "700" }]}>
                {trail.trailblaze_score.toFixed(1)} / 10
              </Text>
            </View>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f8fafc" },
  header: {
    backgroundColor: "#166534",
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  backBtn: { paddingVertical: 4, paddingRight: 8 },
  backText: { color: "#bbf7d0", fontSize: 14, fontWeight: "600" },
  headerTitle: { color: "#fff", fontSize: 16, fontWeight: "700", flex: 1 },
  content: { paddingBottom: 40 },
  hero: {
    backgroundColor: "#166534",
    paddingVertical: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  heroEmoji: { fontSize: 48 },
  heroName: {
    color: "#fff",
    fontSize: 20,
    fontWeight: "800",
    marginTop: 8,
    textAlign: "center",
    paddingHorizontal: 20,
  },
  statsRow: {
    flexDirection: "row",
    gap: 8,
    padding: 16,
    marginTop: -16,
  },
  statCard: {
    flex: 1,
    backgroundColor: "#fff",
    borderRadius: 12,
    padding: 12,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 2,
  },
  statLabel: { fontSize: 10, color: "#64748b", textTransform: "uppercase", fontWeight: "600" },
  statValue: { fontSize: 15, fontWeight: "700", color: "#1e293b", marginTop: 4 },
  section: {
    backgroundColor: "#fff",
    marginHorizontal: 16,
    marginTop: 8,
    borderRadius: 12,
    padding: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 2,
    elevation: 1,
  },
  sectionTitle: { fontSize: 13, fontWeight: "700", color: "#1e293b", marginBottom: 12 },
  infoRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#f1f5f9",
  },
  infoLabel: { fontSize: 13, color: "#64748b" },
  infoValue: { fontSize: 13, color: "#1e293b", fontWeight: "500" },
});
