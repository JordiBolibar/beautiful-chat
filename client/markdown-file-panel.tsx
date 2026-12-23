import { type PluginFilePanelProps, useFileText } from "@getpaseo/plugin/client";
import { useEffect, useMemo } from "react";
import { ScrollView, Text, View } from "react-native";
import { hostFontEscape } from "./components/host-font-escape";
import { MarkdownView } from "./components/markdown/markdown-view";
import { buildThemeTokens } from "./components/theme-tokens";
import { TEXT_SIZE_SCALE, useEnhancerPreferences } from "./preferences";
import { useMarkdownLinks } from "./use-markdown-links";

/** A rendered `.md` tab whose links work, also the links to other files. */
export function MarkdownFilePanel({
  file,
  theme,
  layout,
  tab,
  workspaceId,
}: PluginFilePanelProps) {
  const { setTitle } = tab;
  const preferences = useEnhancerPreferences();
  const tokens = useMemo(
    () => buildThemeTokens(theme.colors, preferences),
    [theme.colors, preferences],
  );
  // A relative link starts from the folder of this file.
  const folder = file.path.replace(/[\\/][^\\/]*$/, "");
  const links = useMarkdownLinks(workspaceId, folder);

  useEffect(() => {
    setTitle(file.name);
    return () => setTitle(null);
  }, [file.name, setTitle]);

  const content = useFileText(file);

  return (
    <View
      {...hostFontEscape}
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
    >
      {links.notice ? (
        <View style={{ paddingHorizontal: 16, paddingVertical: 8, backgroundColor: tokens.warningBg }}>
          <Text style={{ color: tokens.warning, fontWeight: "600" }}>{links.notice}</Text>
        </View>
      ) : null}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: layout.compact ? 14 : 28,
          width: "100%",
          maxWidth: 860,
          alignSelf: "center",
        }}
      >
        {content.status === "ready" ? (
          <MarkdownView
            text={content.text}
            tokens={tokens}
            variant="document"
            textScale={TEXT_SIZE_SCALE[preferences.textSize]}
            onLinkPress={links.press}
          />
        ) : (
          <Text style={{ color: theme.colors.foregroundMuted }}>
            {content.status === "error" ? content.error.message : "Loading..."}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}
