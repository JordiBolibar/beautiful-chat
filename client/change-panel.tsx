import {
  type PluginWorkspacePanelProps,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { readFileRpc } from "../shared/file-rpc";
import { buildChangeView } from "./change-view";
import { CodeView } from "./components/code-view";
import { hostFontEscape } from "./components/host-font-escape";
import { buildThemeTokens, type ExtendedThemeTokens } from "./components/theme-tokens";
import { useEnhancerPreferences } from "./preferences";

export interface ChangePanelParams {
  [key: string]: string;
  path: string;
  /** The unified diff of the edit card that was pressed. */
  diff: string;
}

function Button({
  label,
  hint,
  tokens,
  onPress,
}: {
  label: string;
  hint: string;
  tokens: ExtendedThemeTokens;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={hint}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: tokens.border,
        backgroundColor: pressed ? tokens.accentBg : tokens.surface2,
      })}
    >
      <Text style={{ color: tokens.foreground, fontSize: 12, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

function Count({ text, color, background }: { text: string; color: string; background: string }) {
  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        backgroundColor: background,
      }}
    >
      <Text style={{ color, fontSize: 12, fontWeight: "700" }}>{text}</Text>
    </View>
  );
}

/** A tab with the whole file, the change of one edit card in place, scrolled to it. */
export function ChangePanel({
  params,
  revision,
  tab,
  theme,
  layout,
  workspaceId,
}: PluginWorkspacePanelProps<ChangePanelParams>) {
  const { path, diff } = params;
  const name = path.split(/[\\/]/).pop() || path;
  const folder = path.slice(0, path.length - name.length).replace(/[\\/]$/, "");
  const { setTitle } = tab;
  const preferences = useEnhancerPreferences();
  const tokens = useMemo(
    () => buildThemeTokens(theme.colors, preferences),
    [theme.colors, preferences],
  );
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const [activeBlock, setActiveBlock] = useState(0);
  const [jump, setJump] = useState(0);

  useEffect(() => {
    setTitle(`${name} (changes)`);
    return () => setTitle(null);
  }, [name, setTitle]);

  // Pressing an edit card again reuses this tab: read the file and jump again.
  const readFile = useRpc(readFileRpc);
  const file = useQuery({
    queryKey: ["beautiful-chat", "file", path, revision],
    queryFn: () => readFile({ path }),
    gcTime: 0,
  });
  useEffect(() => setActiveBlock(0), [revision, diff]);

  const text = file.data?.text;
  const committed = file.data?.committed;
  const change = useMemo(
    () => (typeof text === "string" ? buildChangeView(text, diff, committed) : null),
    [text, diff, committed],
  );
  const count = change?.blocks.length ?? 0;

  const goTo = (block: number) => {
    setActiveBlock((block + count) % count);
    setJump((value) => value + 1);
  };

  const openPlainFile = () => {
    // A block can start with removed lines, which have no number in the file.
    const line = change?.rows
      .slice(change.blocks[activeBlock]?.start ?? 0)
      .find((row) => row.newNumber !== undefined)?.newNumber;
    workspaceLayout.open({
      panelId: "paseo/file",
      params: { path, ...(line ? { lineStart: line } : {}) },
    });
  };

  const message = file.isError
    ? String(file.error)
    : file.data?.error
      ? file.data.error
      : change
        ? null
        : "Loading...";

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View
        {...hostFontEscape}
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: layout.compact ? 10 : 16,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: tokens.border,
          backgroundColor: tokens.surface1,
        }}
      >
        <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 160 }}>
          <Text
            numberOfLines={1}
            style={{ color: tokens.foreground, fontSize: 14, fontWeight: "700" }}
          >
            {name}
          </Text>
          <Text
            numberOfLines={1}
            ellipsizeMode="head"
            style={{ color: tokens.foregroundMuted, fontSize: 11 }}
          >
            {folder}
          </Text>
        </View>
        {change ? (
          <>
            <Count text={`+${change.added}`} color={tokens.success} background={tokens.successBg} />
            <Count text={`−${change.removed}`} color={tokens.danger} background={tokens.dangerBg} />
          </>
        ) : null}
        {count > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Button
              label="↑"
              hint="Previous change"
              tokens={tokens}
              onPress={() => goTo(activeBlock - 1)}
            />
            <Text style={{ color: tokens.foregroundMuted, fontSize: 12 }}>
              {activeBlock + 1} / {count}
            </Text>
            <Button
              label="↓"
              hint="Next change"
              tokens={tokens}
              onPress={() => goTo(activeBlock + 1)}
            />
          </View>
        ) : null}
        <Button label="Open file" hint={`Open ${name}`} tokens={tokens} onPress={openPlainFile} />
      </View>
      {message !== null || !change ? (
        <Text style={{ padding: 16, color: theme.colors.foregroundMuted }}>{message}</Text>
      ) : (
        <CodeView
          rows={change.rows}
          blocks={change.blocks}
          activeBlock={activeBlock}
          scrollKey={`${revision}:${jump}`}
          filename={name}
          tokens={tokens}
          theme={theme}
          onSelectBlock={goTo}
        />
      )}
    </View>
  );
}
