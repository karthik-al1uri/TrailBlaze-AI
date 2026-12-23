import { Compass, Heart, MessageCircle, User } from "lucide-react";
import type { TabItem } from "@/components/ui";
import type { AppTab } from "@/store/app";

export const TAB_LABEL: Record<AppTab, string> = {
  explore: "Explore",
  saved: "Saved",
  ask: "Ask AI",
  me: "Me",
};

export const TAB_ICON: Record<AppTab, typeof Compass> = {
  explore: Compass,
  saved: Heart,
  ask: MessageCircle,
  me: User,
};

export const TAB_ITEMS: TabItem[] = (Object.keys(TAB_LABEL) as AppTab[]).map((id) => {
  const Icon = TAB_ICON[id];
  return { id, label: TAB_LABEL[id], icon: <Icon className="size-4" aria-hidden="true" /> };
});
