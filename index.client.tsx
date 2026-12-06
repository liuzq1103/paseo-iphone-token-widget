import type {
  PluginClientContext,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { WidgetScreen } from "./client/WidgetScreen";
import { WidgetSettingsScreen } from "./client/WidgetSettingsScreen";
import { pluginMessages } from "./client/i18n";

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
    title: pluginMessages.message("nav.screenTitle"),
    Component: (props) => (
      <WidgetScreen {...props} onOpenSettings={() => client.openSettings("settings")} />
    ),
  });

  const removeSidebar = client.addSidebarFooterItem({
    id: "iphone-widget",
    title: pluginMessages.message("nav.sidebarTitle"),
    Component: WidgetSidebarItem,
  });

  const removeCommand = client.addCommandCenterItem({
    id: "open-iphone-widget",
    title: pluginMessages.message("nav.commandTitle"),
    icon: "Smartphone",
    keywords: ["widget", "iphone", "scriptable", "quota", "token", "小组件", "配额"],
    context: "global",
    onSelect: ({ openScreen }) => {
      openScreen({ screenId: "main" });
    },
  });

  const removeSettings = client.addSettingsScreen({
    id: "settings",
    title: pluginMessages.message("nav.settingsTitle"),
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
