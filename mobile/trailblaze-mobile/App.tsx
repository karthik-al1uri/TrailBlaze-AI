import React, { useState } from "react";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import HomeScreen from "./src/screens/HomeScreen";
import MapScreen from "./src/screens/MapScreen";
import ChatScreen from "./src/screens/ChatScreen";
import TrailDetailScreen from "./src/screens/TrailDetailScreen";
import type { MapTrail } from "./src/api/client";
import { View, TouchableOpacity, Text, StyleSheet } from "react-native";

type Tab = "home" | "map" | "chat";

export default function App() {
  const [tab, setTab] = useState<Tab>("home");
  const [selectedTrail, setSelectedTrail] = useState<MapTrail | null>(null);

  const handleTrailPress = (trail: MapTrail) => {
    setSelectedTrail(trail);
  };

  if (selectedTrail) {
    return (
      <SafeAreaProvider>
        <StatusBar style="light" />
        <TrailDetailScreen
          trail={selectedTrail}
          onBack={() => setSelectedTrail(null)}
        />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <View style={styles.container}>
        {tab === "home" && <HomeScreen onTrailPress={handleTrailPress} />}
        {tab === "map" && <MapScreen onTrailPress={handleTrailPress} />}
        {tab === "chat" && <ChatScreen />}

        {/* Bottom Tab Bar */}
        <View style={styles.tabBar}>
          {([
            { key: "home" as Tab, label: "Home", emoji: "🏠" },
            { key: "map" as Tab, label: "Map", emoji: "🗺️" },
            { key: "chat" as Tab, label: "Chat", emoji: "💬" },
          ]).map((item) => (
            <TouchableOpacity
              key={item.key}
              style={styles.tabItem}
              onPress={() => setTab(item.key)}
            >
              <Text style={styles.tabEmoji}>{item.emoji}</Text>
              <Text
                style={[
                  styles.tabLabel,
                  tab === item.key && styles.tabLabelActive,
                ]}
              >
                {item.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  tabBar: {
    flexDirection: "row",
    backgroundColor: "#fff",
    borderTopWidth: 1,
    borderTopColor: "#e2e8f0",
    paddingBottom: 20,
    paddingTop: 8,
  },
  tabItem: { flex: 1, alignItems: "center" },
  tabEmoji: { fontSize: 20 },
  tabLabel: { fontSize: 10, color: "#94a3b8", fontWeight: "600", marginTop: 2 },
  tabLabelActive: { color: "#166534" },
});
