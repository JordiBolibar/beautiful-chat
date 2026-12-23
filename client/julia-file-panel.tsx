import { type PluginFilePanelProps, useFileText } from "@getpaseo/plugin/client";
import { useEffect, useMemo } from "react";
import { Text, View } from "react-native";
import { type ChangeRow, splitFileLines } from "./change-view";
import { CodeView } from "./components/code-view";
import { buildThemeTokens } from "./components/theme-tokens";
import { useEnhancerPreferences } from "./preferences";

/**
 * A read-only tab for `.jl` files. Paseo's own file viewer has no Julia
 * grammar, so the daemon side of this plugin colours the code instead.
 */
export function JuliaFilePanel({ file, theme, tab }: PluginFilePanelProps) {
  const { setTitle } = tab;
  const preferences = useEnhancerPreferences();
  const tokens = useMemo(
    () => buildThemeTokens(theme.colors, preferences),
    [theme.colors, preferences],
  );

  // Name the tab after the file, not after the panel.
  useEffect(() => {
    setTitle(file.name);
    return () => setTitle(null);
  }, [file.name, setTitle]);

  // The text is read again when the file changes on disk.
  const content = useFileText(file);
  const code = content.status === "ready" ? content.text : "";
  const rows = useMemo<ChangeRow[]>(
    () =>
      splitFileLines(code).map((text, at) => ({ kind: "same", text, newNumber: at + 1 })),
    [code],
  );

  if (content.status !== "ready") {
    return (
      <View style={{ flex: 1, padding: 16, backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>
          {content.status === "error" ? content.error.message : "Loading..."}
        </Text>
      </View>
    );
  }

  return (
    <CodeView rows={rows} language="julia" filename={file.name} tokens={tokens} theme={theme} />
  );
}
