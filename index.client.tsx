import type {
  PluginClientContext,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { WidgetScreen } from "./client/WidgetScreen";
import { WidgetSettingsScreen } from "./client/WidgetSettingsScreen";

function WidgetSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Smartphone"
      active={currentScreen?.screenId === "main"}
      onPress={() => openScreen({ screenId: "main" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const removeScreen = client.addScreen({
    id: "main",
    title: "iPhone Token Widget",
    Component: (props) => (
      <WidgetScreen {...props} onOpenSettings={() => client.openSettings("settings")} />
    ),
  });

  const removeSidebar = client.addSidebarFooterItem({
    id: "iphone-widget",
    title: "iPhone Widget",
    Component: WidgetSidebarItem,
  });

  const removeCommand = client.addCommandCenterItem({
    id: "open-iphone-widget",
    title: "Open iPhone Token Widget",
    icon: "Smartphone",
    keywords: ["widget", "iphone", "scriptable", "quota", "token"],
    context: "global",
    onSelect: ({ openScreen }) => {
      openScreen({ screenId: "main" });
    },
  });

  const removeSettings = client.addSettingsScreen({
    id: "settings",
    title: "iPhone Token Widget",
    icon: "Smartphone",
    Component: WidgetSettingsScreen,
  });

  return () => {
    removeScreen();
    removeSidebar();
    removeCommand();
    removeSettings();
  };
}
