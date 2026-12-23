import type { PluginTheme } from "@getpaseo/plugin";
import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Platform, Pressable, Text, View, type TextStyle } from "react-native";
import type { ChangeRow, ChangeView } from "../change-view";
import { useHighlightedLines, type HighlightLine, type HighlightToken } from "../highlight";
import { hostFontEscape } from "./host-font-escape";
import { unselectable } from "./selection";
import { withAlpha, type ExtendedThemeTokens } from "./theme-tokens";

export interface CodeViewProps {
  rows: ChangeRow[];
  blocks?: ChangeView["blocks"];
  /** The block that was jumped to. It gets a stronger tint. */
  activeBlock?: number;
  /** Changes when the list has to scroll to the active block again. */
  scrollKey?: string;
  language?: string;
  filename: string;
  tokens: ExtendedThemeTokens;
  theme: PluginTheme;
  onSelectBlock?: (block: number) => void;
}

/** Highlights one side of the diff and maps the lines back to their rows. */
function useSideLines(
  rows: ChangeRow[],
  skip: ChangeRow["kind"],
  request: { language?: string; filename: string; dark: boolean },
): Map<ChangeRow, HighlightLine> {
  const side = useMemo(
    () => rows.filter((row) => row.kind !== skip && row.kind !== "note"),
    [rows, skip],
  );
  const code = useMemo(() => side.map((row) => row.text).join("\n"), [side]);
  const { lines } = useHighlightedLines({ code, ...request });
  return useMemo(() => new Map(side.map((row, at) => [row, lines?.[at] ?? []])), [side, lines]);
}

/** Cuts the tokens at the marked range, so the range can get its own background. */
function splitAtMark(line: HighlightToken[], mark: [number, number] | undefined) {
  const parts: Array<HighlightToken & { marked: boolean }> = [];
  let at = 0;
  for (const token of line) {
    const end = at + token.text.length;
    const cuts = [at, ...(mark ?? []).filter((cut) => cut > at && cut < end), end];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const start = cuts[i]!;
      parts.push({
        ...token,
        text: token.text.slice(start - at, cuts[i + 1]! - at),
        marked: mark !== undefined && start >= mark[0] && start < mark[1],
      });
    }
    at = end;
  }
  return parts;
}

/** Code with line numbers, diff colours and a strip that shows where the changes are. */
export function CodeView({
  rows,
  blocks = [],
  activeBlock = 0,
  scrollKey = "",
  language,
  filename,
  tokens,
  theme,
  onSelectBlock,
}: CodeViewProps) {
  const list = useRef<FlatList<ChangeRow>>(null);
  // Measured sizes, needed to know where each row is before it is drawn.
  const [listWidth, setListWidth] = useState(0);
  const [charWidth, setCharWidth] = useState(0);
  const measured = listWidth > 0 && charWidth > 0;
  const request = { language, filename, dark: tokens.isDark };
  const newSide = useSideLines(rows, "remove", request);
  const oldSide = useSideLines(rows, "add", request);

  const active = blocks[activeBlock];
  const target = active?.start;

  // Scroll to the change, a quarter of the way down the screen.
  useEffect(() => {
    if (target === undefined || !measured) return;
    const timer = setTimeout(() => {
      list.current?.scrollToIndex({ index: target, viewPosition: 0.25, animated: false });
    }, 60);
    return () => clearTimeout(timer);
  }, [target, scrollKey, measured]);

  // Phones do not have the web code font, so they use their own monospace face.
  const fontSize = theme.fontSize?.code ?? 12;
  const lineHeight = Math.round(fontSize * 1.65);
  const textStyle: TextStyle = {
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: tokens.fontCode,
    }),
    fontSize,
    lineHeight,
    color: tokens.foreground,
  };

  const highestNumber = rows.reduce(
    (highest, row) => Math.max(highest, row.newNumber ?? 0, row.oldNumber ?? 0),
    1,
  );
  // A monospace digit is about 0.62 of the font size wide, plus the padding.
  const gutterWidth = Math.ceil(String(highestNumber).length * fontSize * 0.62) + 12;
  const hasChanges = blocks.length > 0;

  // The height of a row follows from how many times its text wraps. The font is
  // monospace, and on the web long lines break at any character, so this is
  // exact there and close on phones.
  const textWidth = listWidth - 3 - (hasChanges ? 2 : 1) * gutterWidth - 26 - 24;
  const columns = Math.max(1, Math.floor(textWidth / (charWidth || 1)));
  const noteHeight = lineHeight + 24;
  const layouts = useMemo(() => {
    let offset = 0;
    return rows.map((row, index) => {
      const length =
        row.kind === "note"
          ? noteHeight
          : Math.max(1, Math.ceil(row.text.replace(/\t/g, "        ").length / columns)) *
            lineHeight;
      const layout = { index, length, offset };
      offset += length;
      return layout;
    });
  }, [rows, columns, lineHeight, noteHeight]);
  const wrapStyle = (Platform.OS === "web" ? { wordBreak: "break-all" } : {}) as TextStyle;

  const gutter = (value: number | undefined, color: string) => (
    <Text
      selectable={false}
      style={[textStyle, unselectable, { width: gutterWidth, textAlign: "right", color }]}
    >
      {value ?? ""}
    </Text>
  );

  const renderRow = ({ item, index }: { item: ChangeRow; index: number }) => {
    if (item.kind === "note") {
      return (
        <View
          style={{
            height: noteHeight,
            justifyContent: "center",
            paddingHorizontal: 16,
            backgroundColor: tokens.warningBg,
          }}
        >
          <Text numberOfLines={1} style={{ color: tokens.warning, fontSize, fontWeight: "600" }}>
            {item.text}
          </Text>
        </View>
      );
    }

    const isAdd = item.kind === "add";
    const isRemove = item.kind === "remove";
    const inActive =
      active !== undefined && index >= active.start && index < active.start + active.length;
    const hue = isAdd ? tokens.success : isRemove ? tokens.danger : null;
    const background = hue ? withAlpha(hue, inActive ? 0.18 : 0.11) : "transparent";
    const line = (isRemove ? oldSide : newSide).get(item);
    const parts = splitAtMark(
      line && line.length > 0 ? line : [{ text: item.text, color: null }],
      item.mark,
    );
    const faded = withAlpha(tokens.foreground, 0.35);

    return (
      <View style={{ flexDirection: "row", backgroundColor: background, paddingRight: 24 }}>
        <View style={{ width: 3, backgroundColor: hue ?? "transparent" }} />
        {hasChanges ? gutter(item.oldNumber, hue ?? faded) : null}
        {gutter(item.newNumber, hue ?? faded)}
        <Text
          selectable={false}
          style={[textStyle, unselectable, { width: 26, textAlign: "center", color: hue ?? faded }]}
        >
          {isAdd ? "+" : isRemove ? "−" : ""}
        </Text>
        <Text selectable style={[textStyle, wrapStyle, { flex: 1 }]}>
          {parts.map((part, position) => (
            <Text
              key={position}
              style={{
                color: part.color ?? tokens.foreground,
                fontWeight: part.bold ? "700" : "400",
                fontStyle: part.italic ? "italic" : "normal",
                backgroundColor: part.marked && hue ? withAlpha(hue, 0.32) : "transparent",
              }}
            >
              {part.text}
            </Text>
          ))}
        </Text>
      </View>
    );
  };

  return (
    // Without the escape, Paseo puts its UI font on the code.
    <View
      {...hostFontEscape}
      style={{ flex: 1, flexDirection: "row", backgroundColor: theme.colors.surface0 }}
    >
      <View style={{ flex: 1 }} onLayout={(event) => setListWidth(event.nativeEvent.layout.width)}>
        {/* Out of sight: measures the width of one character. */}
        <Text
          selectable={false}
          onLayout={(event) => setCharWidth(event.nativeEvent.layout.width / 50)}
          style={[textStyle, { position: "absolute", opacity: 0, alignSelf: "flex-start" }]}
        >
          {"0".repeat(50)}
        </Text>
        {measured ? (
          <FlatList
            ref={list}
            style={{ flex: 1 }}
            data={rows}
            extraData={`${activeBlock}:${newSide.size}:${tokens.isDark}`}
            keyExtractor={(_, index) => String(index)}
            initialNumToRender={80}
            renderItem={renderRow}
            getItemLayout={(_, index) => layouts[index] ?? { index, length: lineHeight, offset: 0 }}
          />
        ) : null}
      </View>
      {hasChanges ? (
        <View style={{ width: 12, backgroundColor: tokens.surface1 }}>
          {blocks.map((block, at) => (
            <Pressable
              key={block.start}
              accessibilityRole="button"
              accessibilityLabel={`Go to change ${at + 1}`}
              onPress={() => onSelectBlock?.(at)}
              style={{
                position: "absolute",
                left: 2,
                right: 2,
                borderRadius: 2,
                top: `${(block.start / rows.length) * 100}%`,
                height: `${(block.length / rows.length) * 100}%`,
                minHeight: 4,
                opacity: at === activeBlock ? 1 : 0.55,
                backgroundColor: rows
                  .slice(block.start, block.start + block.length)
                  .some((row) => row.kind === "add")
                  ? tokens.success
                  : tokens.danger,
              }}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}
