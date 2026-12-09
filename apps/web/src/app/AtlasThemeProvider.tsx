import { ConfigProvider, theme } from "antd";
import { type ReactNode, useSyncExternalStore } from "react";

function subscribeToTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-bs-theme"],
  });
  return () => observer.disconnect();
}

function isDarkTheme() {
  return document.documentElement.dataset.bsTheme === "dark";
}

export function AtlasThemeProvider({ children }: { children: ReactNode }) {
  const dark = useSyncExternalStore(subscribeToTheme, isDarkTheme);

  return (
    <ConfigProvider
      theme={{
        algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        components: {
          ...(dark ? {
            Button: {
              defaultBg: "#243d60",
              defaultHoverBg: "#304e77",
              defaultActiveBg: "#1c324f",
            },
            Menu: {
              darkItemBg: "#162a46",
              darkPopupBg: "#203755",
              darkSubMenuItemBg: "#162a46",
              darkItemHoverBg: "#29466b",
              darkItemSelectedBg: "#3257a0",
            },
          } : {}),
          Table: {
            headerBg: dark ? "#233c5b" : "#f5f7fa",
            headerColor: dark ? "#e2e8f0" : "#344054",
            headerSplitColor: "transparent",
            cellPaddingBlock: 14,
            cellPaddingBlockMD: 12,
            cellPaddingBlockSM: 8,
            cellPaddingInline: 16,
            cellPaddingInlineMD: 14,
            cellPaddingInlineSM: 12,
          },
        },
        token: {
          ...(dark ? {
            colorBgBase: "#132239",
            colorBgLayout: "#132239",
            colorBgContainer: "#1b304c",
            colorBgElevated: "#223b5c",
            colorBgContainerDisabled: "#263851",
            colorBorder: "#3e5678",
            colorBorderSecondary: "#304865",
            colorTextBase: "#f0f5ff",
          } : {}),
          colorPrimary: dark ? "#8c9eff" : "#3451be",
          borderRadius: 8,
          fontFamily: 'Inter, "Segoe UI", system-ui, sans-serif',
        },
      }}
    >
      {children}
    </ConfigProvider>
  );
}
