import { type PluginFilePanelProps, useFileText } from "@getpaseo/plugin/client";
import { useEffect, useMemo } from "react";
import { FlatList, Platform, Text, View } from "react-native";
import { hostFontEscape } from "./components/host-font-escape";
import { unselectable } from "./components/selection";
import { buildThemeTokens } from "./components/theme-tokens";
import { useHighlightedLines, type HighlightLine } from "./highlight";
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
  const highlighted = useHighlightedLines({ code, language: "julia", dark: tokens.isDark });

  // Plain lines are shown until the colours arrive, and for files that are too
  // large to highlight.
  const lines = useMemo<HighlightLine[]>(
    () => highlighted.lines ?? code.split(/\r?\n/).map((text) => [{ text, color: null }]),
    [highlighted.lines, code],
  );

  // Phones do not have the web code font, so they use their own monospace face.
  const fontSize = theme.fontSize?.code ?? 12;
  const textStyle = {
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: tokens.fontCode,
    }),
    fontSize,
    color: tokens.foreground,
  };
  // A monospace digit is about 0.62 of the font size wide, plus the padding.
  const gutterWidth = Math.ceil(String(lines.length).length * fontSize * 0.62) + 16;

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
    // Without the escape, Paseo puts its UI font on the code.
    <View {...hostFontEscape} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <FlatList
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingVertical: 8 }}
        data={lines}
        keyExtractor={(_, index) => String(index)}
        initialNumToRender={80}
        renderItem={({ item, index }) => (
          <View style={{ flexDirection: "row", paddingRight: 12 }}>
            <Text
              selectable={false}
              style={[
                textStyle,
                unselectable,
                {
                  width: gutterWidth,
                  paddingRight: 12,
                  textAlign: "right",
                  color: theme.colors.foregroundMuted,
                },
              ]}
            >
              {index + 1}
            </Text>
            <Text selectable style={[textStyle, { flex: 1 }]}>
              {item.map((token, position) => (
                <Text
                  key={position}
                  style={{
                    color: token.color ?? tokens.foreground,
                    fontWeight: token.bold ? "700" : "400",
                    fontStyle: token.italic ? "italic" : "normal",
                  }}
                >
                  {token.text}
                </Text>
              ))}
            </Text>
          </View>
        )}
      />
    </View>
  );
}
