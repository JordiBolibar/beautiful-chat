import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useAgent, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { useRevealedText } from "@getpaseo/plugin/client/react-native";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { buildThemeTokens } from "./components/theme-tokens";
import { ToolCallout, ToolGroupCard } from "./components/tool-callouts";
import { ReasoningTrace } from "./components/reasoning-trace";
import { TaskList } from "./components/task-list";
import { UserMessage } from "./components/user-message";
import { hostFontEscape, hostFontEscapeDimmed } from "./components/host-font-escape";
import { promptRowAnchor } from "./components/prompt-anchor";
import { surfaceProps } from "./components/view-props";
import { useSelectionActions } from "./components/selection-actions";
import { usePointerGlow } from "./components/glow";
import type { TurnUsage } from "./components/user-message";
import { NoticeCallout } from "./components/notice-callout";
import { TEXT_SIZE_SCALE, useEnhancerPreferences } from "./preferences";
import { isSmallCardBody } from "./card-size";
import { getAttachedToolGroupMembers, useToolGroupRow } from "./tool-groups";
import { readToolCallFacts, toolKindFromFacts } from "./tool-kind";
import { useSingleToolStory } from "./group-summary";
import { buildHubData } from "./hub-details";
import { publishHubSnapshot } from "./hub-activity";
import { MarkdownView } from "./components/markdown/markdown-view";
import { TimelineTailHub } from "./components/hub-live";
import { AssistantFooter } from "./components/turn-footer";
import { SystemCard } from "./components/system-card";
import { parseSystemEnvelope } from "./system-envelope";
import { useIsTimelineTail } from "./timeline-tail";
import type {
  ToolCalloutData,
  ToolCallKind,
  ReasoningTraceData,
  TaskListData,
  TaskItemData,
  EvalCell,
  HubData,
  McpToolData,
  NoticeCalloutData,
  PaseoToolData,
  GitHubToolData,
} from "../shared/contracts";
import { revealPathRpc } from "../shared/file-rpc";
import { buildGitHubData } from "./github-request";
import { useImageFile } from "./image-file";
import { resolveFilePath } from "./open-file";
import { useOpenFile } from "./use-open-file";
import { useMarkdownLinks } from "./use-markdown-links";

type JsonValue = boolean | null | number | string | JsonValue[] | { [key: string]: JsonValue };

function toJsonValue(value: unknown): JsonValue {
  return value as JsonValue;
}

export interface LiveToolCallPayload {
  name: string;
  status: string;
  detail?: Record<string, unknown>;
  callId?: string;
  /** Set when the call folds into a group of consecutive work calls. */
  group?: {
    id: string;
    role: "head" | "member";
  };
  error?: string | null;
  phase?: string;
}

export interface LiveReasoningPayload {
  text: string;
  phase?: string;
}

export interface LiveTodoPayload {
  items: Array<Record<string, unknown>>;
  phase?: string;
}

export interface LiveNoticePayload {
  level: string;
  message: string;
  fatal?: boolean;
}

function extractStringProp(obj: unknown, key: string): string | undefined {
  if (obj && typeof obj === "object" && key in obj) {
    const val = Reflect.get(obj, key);
    return typeof val === "string" ? val : undefined;
  }
  return undefined;
}

/** The eval result nests its cells under `details`, not under the call input. */
interface RawEvalCell {
  title?: unknown;
  code?: unknown;
  language?: unknown;
  output?: unknown;
}

/**
 * Eval reports the source it ran and the text that source printed. Both live
 * inside the result payload, so reading only the top level yields a JSON blob
 * where the cell should be.
 */
export function extractEvalCells(
  detail: Record<string, unknown>,
  input: Record<string, unknown>,
  output: unknown,
): EvalCell[] {
  const container =
    output && typeof output === "object" ? (output as Record<string, unknown>) : detail;
  const details =
    container.details && typeof container.details === "object"
      ? (container.details as Record<string, unknown>)
      : {};
  const fallbackLanguage =
    typeof details.language === "string"
      ? details.language
      : typeof input.language === "string"
        ? input.language
        : "js";

  const raw = Array.isArray(details.cells) ? (details.cells as RawEvalCell[]) : [];
  const cells = raw
    .map((cell): EvalCell | null => {
      const code = typeof cell.code === "string" ? cell.code : "";
      if (!code) return null;
      return {
        title: typeof cell.title === "string" ? cell.title : undefined,
        code,
        language: normalizeKernel(
          typeof cell.language === "string" ? cell.language : fallbackLanguage,
        ),
        output: typeof cell.output === "string" ? cell.output : undefined,
      };
    })
    .filter((cell): cell is EvalCell => cell !== null);

  if (cells.length > 0) return cells;

  // A provider that does not nest still supplies the source on the call input.
  const code = typeof input.code === "string" ? input.code : "";
  if (!code) return [];
  return [
    {
      title: typeof input.title === "string" ? input.title : undefined,
      code,
      language: normalizeKernel(fallbackLanguage),
      output: extractContentText(container),
    },
  ];
}

/** Kernel ids are short; the highlighter names dialects in full. */
function normalizeKernel(language: string): string {
  const id = language.toLowerCase();
  if (id === "py" || id === "python") return "python";
  return "typescript";
}

/** A tool's human-readable text sits in the first text block of `content`. */
export function extractContentText(container: Record<string, unknown>): string | undefined {
  const content = container.content;
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (block && typeof block === "object") {
      const text = (block as Record<string, unknown>).text;
      if (typeof text === "string" && text.length > 0) return text;
    }
  }
  return undefined;
}

/** Eval times the whole run and reports it beside the cells. */
export function extractEvalDuration(output: unknown): number | undefined {
  if (!output || typeof output !== "object") return undefined;
  const details = (output as Record<string, unknown>).details;

  if (!details || typeof details !== "object") return undefined;
  const value = (details as Record<string, unknown>).durationMs;
  return typeof value === "number" ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * One `task` call spawns a batch, so the card reads the call's own arguments:
 * the shared `context` and the `tasks` array. The result text only confirms
 * the ids, and it is absent while the call is still running, which is exactly
 * when the reader most wants to see what was sent.
 */
export function buildSubagentBatch(input: Record<string, unknown>): ToolCalloutData["subagent"] {
  const entries = Array.isArray(input.tasks) ? input.tasks : [];
  const agents = entries.flatMap((entry, index) => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    const brief = asString(row.task);
    if (!brief) return [];
    return [
      {
        name: asString(row.name) ?? `agent ${index + 1}`,
        agentType: asString(row.agent) ?? "task",
        task: brief,
      },
    ];
  });
  if (agents.length === 0) return undefined;
  const context = asString(input.context);
  return context ? { context, agents } : { agents };
}

/** Splits `mcp__server__tool` and keeps the call's own arguments and result. */
export function buildMcpData(
  rawName: string,
  input: Record<string, unknown>,
  output: unknown,
  durationMs: number | undefined,
): McpToolData {
  const parts = rawName.replace(/^mcp__/, "").split("__");
  return {
    server: parts.length > 1 ? (parts[0] ?? "mcp") : "mcp",
    tool: parts.length > 1 ? parts.slice(1).join(" / ") : (parts[0] ?? rawName),
    arguments: input,
    // An MCP server answers with content blocks. Keeping the envelope here put
    // `{"content":[{"type":"text",…}]}` in the response panel, so the prose is
    // unwrapped first and only a genuinely structured payload stays an object.
    result:
      (output && typeof output === "object"
        ? extractContentText(output as Record<string, unknown>)
        : undefined) ?? (output === "" ? undefined : output),
    durationMs,
  };
}

/** Paseo's own agent tools. Only `create_agent` carries a record worth a card. */
export function buildPaseoData(
  rawName: string,
  input: Record<string, unknown>,
  outputText: string | undefined,
  durationMs: number | undefined,
): PaseoToolData | undefined {
  if (rawName !== "create_agent") return undefined;
  const provider = asString(input.provider) ?? "agent";
  const [providerId, model] = provider.split("/");
  return {
    id: `paseo-${rawName}`,
    tool: "create_agent",
    durationMs,
    createAgent: {
      title: asString(input.title) ?? "New agent",
      provider: providerId ?? provider,
      model: model ?? asString(input.model),
      initialPrompt: asString(input.initialPrompt) ?? "",
      agentId: outputText?.match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0],
      status: "created",
    },
  };
}

interface AskOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

/**
 * The ask tool nests its prompt under `questions`, so reading `input.question`
 * finds nothing and the options never reach the callout.
 */
export function extractAskQuestion(input: Record<string, unknown>): {
  question: string;
  options: AskOption[];
} | null {
  const raw = Array.isArray(input.questions)
    ? (input.questions[0] as Record<string, unknown> | undefined)
    : typeof input.question === "string"
      ? input
      : undefined;
  if (!raw) return null;

  const question = typeof raw.question === "string" ? raw.question : "";
  const recommended = typeof raw.recommended === "number" ? raw.recommended : undefined;
  const options = Array.isArray(raw.options)
    ? raw.options.flatMap((entry, index): AskOption[] => {
        if (!entry || typeof entry !== "object") return [];
        const option = entry as Record<string, unknown>;
        const label = typeof option.label === "string" ? option.label : "";
        if (!label) return [];
        return [
          {
            id: typeof option.id === "string" ? option.id : `opt-${index}`,
            label,
            description: typeof option.description === "string" ? option.description : undefined,
            recommended: index === recommended,
          },
        ];
      })
    : [];

  if (!question && options.length === 0) return null;
  return { question, options };
}

/**
 * The chosen answer is reported as prose, so the prefix is stripped and the
 * remainder kept verbatim — it may be a typed reply rather than a label.
 */
export function extractAskAnswer(text?: string): string | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const match = trimmed.match(/^user\s+(?:selected|answered|chose)\s*:?\s*/i);
  const answer = match ? trimmed.slice(match[0].length).trim() : trimmed;
  return answer.length > 0 ? answer : undefined;
}

/**
 * The selected option labels.
 *
 * The ask result nests its answer, so reading the top level yields the whole
 * JSON object where the choice should be. `details.selectedOptions` is the
 * authoritative list and covers multi-select; the prose line is the fallback
 * for a host that does not report it. A typed reply arrives here too, and
 * matches no option label, which is exactly how free text should behave.
 */
export function extractAskSelections(output: unknown, outputText?: string): string[] {
  const container =
    output && typeof output === "object" ? (output as Record<string, unknown>) : undefined;

  const details = container?.details;
  if (details && typeof details === "object") {
    const selected = (details as Record<string, unknown>).selectedOptions;
    if (Array.isArray(selected)) {
      const labels = selected.filter(
        (entry): entry is string => typeof entry === "string" && entry.length > 0,
      );
      if (labels.length > 0) return labels;
    }
  }

  const prose = container ? extractContentText(container) : outputText;
  const single = extractAskAnswer(prose);
  return single ? [single] : [];
}

/** Extension to the language ids the highlighter and the devicons share. */
const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  py: "python",
  rs: "rust",
  go: "go",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  json: "json",
  jsonc: "json",
  md: "markdown",
  markdown: "markdown",
  html: "html",
  htm: "html",
  css: "css",
  scss: "css",
  sass: "css",
  sql: "sql",
  yml: "yaml",
  yaml: "yaml",
};

/**
 * The language a file is written in, read from its path.
 *
 * Nothing upstream reports this, so the callout used to carry no language at
 * all: the header fell back to a letter monogram and the code block assumed
 * TypeScript, which mislabels every Python or Rust read it renders.
 */
export function languageFromPath(filePath?: string): string | undefined {
  if (!filePath) return undefined;
  const base = (filePath.toLowerCase().split(/[/\\]/).pop() ?? "").split(/[\s:?#]/)[0] ?? "";
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "docker";
  if (!base.includes(".")) return undefined;
  const ext = base.split(".").pop() ?? "";
  return LANGUAGE_BY_EXTENSION[ext];
}

/**
 * A unified-diff hunk rebuilt from an edit's replacement pair. History the
 * daemon re-serves after a session load arrives without the precomputed
 * unified diff, but the pair still rides along in the tool detail or in the
 * tool's input JSON, so the card keeps a colored diff instead of an empty
 * body. No context lines: the file body around the replacement is not part
 * of the payload.
 */
function buildReplacementDiff(
  detail: Record<string, unknown>,
  input: Record<string, unknown>,
): string | undefined {
  const pick = (obj: Record<string, unknown>, keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = obj[key];
      if (typeof value === "string") return value;
    }
    return undefined;
  };
  const oldText =
    pick(detail, ["oldString", "oldText", "old_string"]) ??
    pick(input, ["oldString", "oldText", "old_string"]);
  const newText =
    pick(detail, ["newString", "newText", "new_string"]) ??
    pick(input, ["newString", "newText", "new_string"]);
  if (oldText === undefined && newText === undefined) return undefined;
  const rows: string[] = [
    `@@ -1,${(oldText ?? "").split("\n").length} +1,${(newText ?? "").split("\n").length} @@`,
  ];
  if (oldText !== undefined) {
    for (const line of oldText.split("\n")) rows.push(`-${line}`);
  }
  if (newText !== undefined) {
    for (const line of newText.split("\n")) rows.push(`+${line}`);
  }
  return rows.join("\n");
}

/** Some providers put a status line ("Edited a.txt") in unifiedDiff. */
function asUnifiedDiff(value: unknown): string | undefined {
  return typeof value === "string" && /^(diff |--- |@@ )/m.test(value.slice(0, 400))
    ? value
    : undefined;
}

/**
 * The card payload a tool call renders. A pure function, because a group card
 * builds the same payload for each of its members. The tool kind comes from
 * the one classifier the transformer also uses (`tool-kind.ts`); an unmapped
 * tool keeps the "bash" card with its own name as the title, as it always did.
 */
export function buildToolCalloutData(data: LiveToolCallPayload): ToolCalloutData {
  const rawName = (data.name || "").toLowerCase();
  const detail = (data.detail && typeof data.detail === "object" ? data.detail : {}) as Record<
    string,
    unknown
  >;
  const facts = readToolCallFacts(detail);
  const { input, filePath, command } = facts;
  const output = detail.output ?? detail.result ?? detail.content ?? "";

  // Universal code / file content extraction
  const code: string | undefined =
    (typeof detail.content === "string" ? detail.content : undefined) ||
    (typeof output === "string" ? output : undefined) ||
    (typeof input.content === "string" ? input.content : undefined);

  // Universal diff extraction
  const diff: string | undefined =
    asUnifiedDiff(detail.unifiedDiff) ||
    (typeof detail.diff === "string" ? detail.diff : undefined) ||
    extractStringProp(output, "diff") ||
    // Rebuild a hunk from the replacement pair.
    buildReplacementDiff(detail, input) ||
    // Last resort: a diff format without the usual markers.
    (typeof detail.unifiedDiff === "string" ? detail.unifiedDiff : undefined);

  // A tool that answers with content blocks carries its prose in
  // `content[0].text`. That text is allowed to be empty — a `hub wait` job
  // snapshot puts everything in `details` and nothing in the text — so there
  // is deliberately no stringify fallback here: a card renders from its typed
  // record instead. Stringifying the envelope is what printed raw JSON.
  const outputText: string | undefined =
    typeof output === "string"
      ? output
      : extractStringProp(output, "stdout") ||
        extractStringProp(output, "text") ||
        (output && typeof output === "object"
          ? extractContentText(output as Record<string, unknown>)
          : undefined);
  const durationMs =
    typeof detail.durationMs === "number" ? detail.durationMs : extractEvalDuration(output);
  const mappedKind = toolKindFromFacts(rawName, facts);
  const toolKind: ToolCallKind = mappedKind ?? "bash";
  let hub: HubData | undefined;
  let mcp: McpToolData | undefined;
  let subagent: ToolCalloutData["subagent"];
  let paseo: PaseoToolData | undefined;
  let github: GitHubToolData | undefined;
  let evalCells: EvalCell[] = [];
  let askOptions: AskOption[] = [];
  let askAnswer: string[] = [];
  let title = data.name || "tool";

  switch (mappedKind) {
    case "github": {
      // A device call is a write: `content` is the request, and the tool's own
      // result text is the reply. They are read separately here because the
      // generic `code` extraction prefers whichever it finds first, which drew
      // the request twice and the answer never.
      const request = asString(input.content) ?? asString(detail.content);
      const reply = outputText && outputText !== request ? outputText : undefined;
      github = buildGitHubData(request, reply);
      title = github
        ? [github.op, github.repo, github.subject].filter(Boolean).join(" ")
        : "GitHub";
      break;
    }
    case "git":
      title = command ? `$ ${command.trim().slice(0, 55)}` : "Git command";
      break;
    case "read":
      title = filePath ? `Read ${filePath.split(/[/\\]/).pop() || filePath}` : "Read file";
      break;
    case "write":
      title = filePath ? `Write ${filePath.split(/[/\\]/).pop() || filePath}` : "Write file";
      break;
    case "edit":
      title = filePath ? `Edit ${filePath.split(/[/\\]/).pop() || filePath}` : "Edit file";
      break;
    case "bash":
    case "shell":
      title = command ? `$ ${command.trim().slice(0, 55)}` : "Execute command";
      break;
    case "thinking":
      title = "Reasoning Process";
      break;
    case "paseo":
      title = `Paseo: ${rawName}`;
      paseo = buildPaseoData(rawName, input, outputText, durationMs);
      break;
    case "mcp":
      title = rawName.replace(/^mcp__/, "").replace(/__/g, " / ");
      mcp = buildMcpData(rawName, input, output, durationMs);
      break;
    case "ask": {
      const asked = extractAskQuestion(input);
      title = asked?.question || "User Decision";
      askOptions = asked?.options ?? [];
      askAnswer = extractAskSelections(output, outputText);
      break;
    }
    case "hub":
      title = `Hub: ${String(input.op || "operation")}`;
      hub = buildHubData(input, outputText, output);
      break;
    case "eval": {
      evalCells = extractEvalCells(detail, input, output);
      const cellTitle = evalCells.find((cell) => cell.title)?.title;
      title = cellTitle ? `Eval: ${cellTitle}` : "Eval Kernel";
      break;
    }
    case "task": {
      subagent = buildSubagentBatch(input);
      const count = subagent?.agents.length ?? 0;
      title =
        count === 1 ? (subagent?.agents[0]?.name ?? "Subagent") : `${count || "No"} subagents`;
      break;
    }
  }

  const exitCodeCandidate =
    typeof detail.exitCode === "number"
      ? detail.exitCode
      : typeof detail.code === "number"
        ? detail.code
        : undefined;

  return {
    id: `live-${rawName}`,
    tool: toolKind,
    title,
    status:
      data.status === "running" ? "running" : data.status === "failed" ? "failed" : "completed",
    filePath,
    language:
      toolKind === "bash" || toolKind === "shell" || toolKind === "git"
        ? "bash"
        : languageFromPath(filePath),
    // A github card reads its typed record; leaving `code` and `output` set
    // would draw the request and the reply a second time.
    code: toolKind === "github" ? undefined : code,
    diff,
    output: toolKind === "github" || evalCells.length > 0 ? undefined : outputText,
    cells: evalCells.length > 0 ? evalCells : undefined,
    askOptions: askOptions.length > 0 ? askOptions : undefined,
    askAnswer: askAnswer.length > 0 ? askAnswer : undefined,
    exitCode: exitCodeCandidate,
    durationMs,
    hub,
    subagent,
    mcp,
    paseo,
    github,
  };
}

/** Why a file name or link did not open a tab. */
function OpenError({ message, color }: { message: string; color: string }) {
  return (
    <Text selectable style={{ color, fontSize: 12, paddingHorizontal: 10, paddingBottom: 4 }}>
      {message}
    </Text>
  );
}

export function LiveToolCallRenderer({
  agentId,
  item,
  theme,
  layout,
  timestamp,
}: PluginTimelineItemProps<LiveToolCallPayload>) {
  const revealPath = useRpc(revealPathRpc);
  const cwd = useAgent(agentId, (agent) => agent.cwd);
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const openFile = useOpenFile(workspaceId);
  const preferences = useEnhancerPreferences();
  const tokens = useMemo(
    () => buildThemeTokens(theme.colors, preferences),
    [theme.colors, preferences],
  );
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  const data = item.data;

  const calloutData = useMemo(() => buildToolCalloutData(data), [data]);

  // Group wiring. Every grouped row reports its agent and timestamp from here
  // (the transform sees neither), so the store can validate membership: a
  // "member" from an older history page, or from another agent streaming
  // through the same module store, detaches and draws its own card.
  const group = data.group;
  const atMs = timestamp.getTime();
  const attached = useToolGroupRow(
    group?.id,
    data.callId,
    agentId,
    atMs,
    group?.role === "head",
  );

  // The dock has no access to the job manager, so the timeline is its only
  // source: every job snapshot that passes through a card is republished, and
  // the store drops the agent's entry once a snapshot reports nothing running.
  const hubData = calloutData.hub;
  useEffect(() => {
    if (!hubData || hubData.kind !== "jobs") return;
    publishHubSnapshot(agentId, {
      at: timestamp.getTime(),
      running: hubData.data.jobs.filter((job) => job.status === "running"),
      agents: hubData.data.agents ?? [],
    });
  }, [hubData, agentId]);

  // Collapse completed tools by default; expand active or failed tools. A
  // completed body the reader can take in at a glance — few output lines on
  // a shell card, few diff lines on an edit — stays open when the
  // auto-expand preference is on.
  const isExpanded = data.status === "running" || data.status === "failed";

  // Pressing a file name opens the file in a Paseo tab, an edit card with its
  // change. Where the app cannot open tabs, the daemon shows the file in the
  // machine's file manager.
  const [openError, setOpenError] = useState<string | null>(null);
  const handleRevealPath = useCallback(
    (path: string, diff?: string) => {
      const reveal = () => void revealPath({ cwd: cwd ?? "", path }).catch(() => {});
      const target = resolveFilePath(cwd, path);
      if (!target) return reveal();
      setOpenError(null);
      void openFile(target, { diff }).then((result) => {
        if (result.status === "unsupported") reveal();
        if (result.status === "refused") setOpenError(result.message);
      });
    },
    [cwd, revealPath, openFile],
  );

  // A member confirmed in its group is drawn by the head's GroupedMemberCard,
  // which loads the image itself — loading it here too would cost a second
  // RPC for the same read.
  const foldedMember = group?.role === "member" && attached;

  // The small-body exception to the fold above. A grouped member never
  // reaches the card below, so it never asks; the group's head carries it.
  // The mapped status is the one the card folds on, so the pin reads it too:
  // a status string the mapping does not know folds the card either way.
  const pinnedOpen =
    preferences.autoExpandSmallCards &&
    calloutData.status === "completed" &&
    !foldedMember &&
    isSmallCardBody(calloutData);

  // Only a read or write of an image asks the daemon for bytes; the hook
  // itself refuses every other path, so a code read costs no RPC.
  const imageFile = useImageFile(
    !foldedMember && (calloutData.tool === "read" || calloutData.tool === "write")
      ? calloutData.filePath
      : undefined,
    cwd,
  );

  // A single command card shows its action in plain words instead of the raw
  // command (Claude Code style); grouped members keep the raw command, because
  // the group's header already speaks. Like every hook here, it runs before
  // the early returns: a row that folds must not change its hook count.
  const singleStory = useSingleToolStory(data.callId, calloutData);

  // A member confirmed in its group draws nothing here: the head's card
  // carries it. The tail note stays, because a member can be the newest row on
  // screen and the running-jobs card anchors to whatever is last.
  if (foldedMember) {
    return (
      <View {...hostFontEscapeDimmed}>
        <TimelineTailHub
          agentId={agentId}
          tokens={tokens}
          itemKey={`tool:${data.callId ?? calloutData.title}:${atMs}`}
          at={atMs}
          kind="tool"
        />
      </View>
    );
  }

  // A head with two or more confirmed members draws one card for the whole
  // run. A single call keeps the plain card: it already collapses, and its
  // own title says more than a count would.
  if (group?.role === "head") {
    const members = getAttachedToolGroupMembers(group.id);
    if (members.length >= 2) {
      const memberCards = members.map((member) => ({
        callId: member.callId,
        data: buildToolCalloutData({
          name: member.payload.name,
          status: member.payload.status,
          detail: member.payload.detail,
          error: member.payload.error,
          phase: member.payload.phase,
        }),
      }));
      return (
        <View {...hostFontEscapeDimmed}>
          <ToolGroupCard
            key={group.id}
            groupId={group.id}
            members={memberCards}
            tokens={tokens}
            cwd={cwd}
            onRevealPath={handleRevealPath}
          />
          {openError ? <OpenError message={openError} color={tokens.warning} /> : null}
          <TimelineTailHub
            agentId={agentId}
            tokens={tokens}
            itemKey={`tool:${data.callId ?? calloutData.title}:${atMs}`}
            at={atMs}
            kind="tool"
          />
        </View>
      );
    }
  }

  return (
    <View {...hostFontEscapeDimmed}>
      <ToolCallout
        data={calloutData}
        tokens={tokens}
        defaultExpanded={isExpanded || pinnedOpen}
        pinnedOpen={pinnedOpen}
        story={singleStory}
        onRevealPath={handleRevealPath}
        imageFile={imageFile}
      />
      {openError ? <OpenError message={openError} color={tokens.warning} /> : null}
      <TimelineTailHub
        agentId={agentId}
        tokens={tokens}
        itemKey={`tool:${data.callId ?? calloutData.title}:${timestamp.getTime()}`}
        at={timestamp.getTime()}
        kind="tool"
      />
    </View>
  );
}

export function LiveReasoningRenderer({
  item,
  theme,
}: PluginTimelineItemProps<LiveReasoningPayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useMemo(
    () => buildThemeTokens(theme.colors, preferences),
    [theme.colors, preferences],
  );
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  const data = item.data;
  // The host owns the reveal cadence, so streamed reasoning animates the same
  // way it does in the native timeline instead of appearing in whole blocks.
  const revealed = useRevealedText(
    data.text || "",
    data.phase === "streaming" ? "streaming" : "complete",
  );

  const reasoningData: ReasoningTraceData = useMemo(() => {
    const rawText = revealed;
    // Split into paragraphs or steps if separated
    const paragraphs = rawText.split("\n\n").filter(Boolean);
    // No fabricated title: slicing the first 60 characters of the body cut
    // words in half and then repeated the same text underneath.
    // The final paragraph is the one still being written, so it reads as
    // active while streaming. That is what advances the timeline rail one
    // tick at a time instead of lighting the whole thing up at once.
    const streaming = data.phase === "streaming";
    const steps = paragraphs.map((p, idx) => ({
      id: `live-step-${idx}`,
      number: idx + 1,
      status:
        streaming && idx === paragraphs.length - 1 ? ("active" as const) : ("completed" as const),
      content: p,
    }));

    return {
      id: "live-reasoning",
      agentModel: "",
      durationMs: 0,
      totalTokens: Math.round(rawText.length / 4),
      status: data.phase === "streaming" ? "thinking" : "completed",
      steps:
        steps.length > 0
          ? steps
          : [
              {
                id: "step-1",
                number: 1,
                title: "Thought Process",
                status: "completed" as const,
                content: rawText,
              },
            ],
    };
  }, [data, revealed]);

  return (
    <View {...hostFontEscapeDimmed}>
      {/* Collapsed by default, streaming included: the rail still shows
          progress, and the transcript is not pushed down by thinking text. */}
      <ReasoningTrace
        data={reasoningData}
        tokens={tokens}
        defaultExpanded={false}
      />
    </View>
  );
}

export function LiveTodoRenderer({ item, theme }: PluginTimelineItemProps<LiveTodoPayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useMemo(
    () => buildThemeTokens(theme.colors, preferences),
    [theme.colors, preferences],
  );
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  const data = item.data;

  const taskListData: TaskListData = useMemo(() => {
    const tasks: TaskItemData[] = (data.items || []).map((task, idx) => ({
      id: typeof task.id === "string" ? task.id : `todo-${idx}`,
      title: typeof task.text === "string" ? task.text : "Untitled task",
      phase: "Execution",
      status:
        task.completed === true
          ? "completed"
          : task.status === "in_progress"
            ? "in_progress"
            : "pending",
    }));

    return {
      id: "live-todo",
      phaseName: "Checklist Progress",
      tasks,
    };
  }, [data]);

  return (
    <View {...hostFontEscapeDimmed}>
      <TaskList data={taskListData} tokens={tokens} />
    </View>
  );
}

export interface LiveAssistantPayload {
  text: string;
}

/**
 * The assistant's own reply, drawn with the plugin's markdown renderer.
 *
 * The host's renderer carries a pipeline this plugin cannot import — mermaid,
 * images, its own file-path links — so `assistantMarkdown` exists to hand the
 * turn back when a reply needs any of that.
 */
export function LiveAssistantRenderer({
  agentId,
  item,
  theme,
  timestamp,
}: PluginTimelineItemProps<LiveAssistantPayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useMemo(
    () => buildThemeTokens(theme.colors, preferences),
    [theme.colors, preferences],
  );
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);

  // Replacing the reply costs the host's footer, which the stream layout hangs
  // off an `assistant_message` item that no longer exists. Rebuild it where the
  // host puts it: under the newest message, once, not under every reply.
  const itemKey = `assistant:${timestamp.getTime()}`;
  const isTail = useIsTimelineTail(itemKey);

  // Job results, IRC relays and reminders arrive as replies because the host
  // files any unclaimed `custom` message under this item kind. They are not
  // the model's words, so they are drawn as a card, not as prose.
  const envelope = useMemo(() => parseSystemEnvelope(item.data.text), [item.data.text]);

  // A file link in the reply starts from the agent's working folder.
  const cwd = useAgent(agentId, (agent) => agent.cwd);
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const links = useMarkdownLinks(workspaceId, cwd);

  return (
    <View {...hostFontEscape}>
      {envelope ? (
        <SystemCard envelope={envelope} tokens={tokens} />
      ) : (
        <MarkdownView
          text={item.data.text}
          tokens={tokens}
          variant={preferences.markdownVariant}
          textScale={TEXT_SIZE_SCALE[preferences.textSize]}
          onLinkPress={links.press}
        />
      )}
      {links.notice ? <OpenError message={links.notice} color={tokens.warning} /> : null}
      {isTail && !envelope ? (
        <AssistantFooter text={item.data.text} at={timestamp} tokens={tokens} />
      ) : null}
      <TimelineTailHub
        agentId={agentId}
        tokens={tokens}
        itemKey={itemKey}
        at={timestamp.getTime()}
        kind="reply"
      />
    </View>
  );
}

/**
 * The host draws a `notification` or `error` item as bare text with an icon,
 * which reads as a different product beside the plugin's callouts. Both carry
 * only a level and a message, so the card is a badge plus that message.
 */
export function LiveNoticeRenderer({ item, theme }: PluginTimelineItemProps<LiveNoticePayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useMemo(
    () => buildThemeTokens(theme.colors, preferences),
    [theme.colors, preferences],
  );
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  const data = item.data;
  const level = data.level === "warning" || data.level === "error" ? data.level : "info";

  const noticeData: NoticeCalloutData = useMemo(
    () => ({
      id: `notice-${data.message.length}-${level}`,
      level,
      message: data.message,
      ...(data.fatal ? { fatal: true } : {}),
    }),
    [data.message, data.fatal, level],
  );

  return (
    <View {...hostFontEscapeDimmed}>
      <NoticeCallout data={noticeData} tokens={tokens} />
    </View>
  );
}

export interface LiveUserMessagePayload {
  text: string;
  images?: string[];
  /** The host's own id for this message, when the provider gave one. */
  messageId?: string;
}

/**
 * Usage is reported on the agent, not on the timeline item, so it is read from
 * the live agent handle while the turn runs and frozen once the agent leaves
 * `running`. A turn this client never observed live has no recoverable usage,
 * so its footer is omitted rather than filled with the current session total.
 */
const LIVE_WINDOW_MS = 5 * 60 * 1000;

export function LiveUserMessageRenderer({
  item,
  theme,
  agentId,
  timestamp,
}: PluginTimelineItemProps<LiveUserMessagePayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useMemo(
    () => buildThemeTokens(theme.colors, preferences),
    [theme.colors, preferences],
  );
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  const paseo = usePaseo();
  const handle = useMemo(() => paseo.agents.ref(agentId), [paseo, agentId]);

  // Decided once, on mount: a replayed turn must not borrow later figures.
  const observedLive = useMemo(
    () => Date.now() - timestamp.getTime() < LIVE_WINDOW_MS,
    [timestamp],
  );

  const snapshot = useAgent(agentId, (agent) => ({
    status: agent.status,
    updatedAt: agent.updatedAt,
  }));
  const running = snapshot?.status === "running";

  const [usage, setUsage] = useState<TurnUsage | null>(null);
  const [frozen, setFrozen] = useState(false);

  useEffect(() => {
    if (!observedLive || frozen) return;
    let cancelled = false;
    handle
      .refresh()
      .then((result) => {
        if (cancelled || !result) return;
        const next = result.agent.lastUsage;
        if (next) setUsage(next);
        // The turn has settled, so this reading is final.
        if (next && !running) setFrozen(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [handle, observedLive, frozen, running, snapshot?.updatedAt]);

  // The same envelopes reach this item kind on some hosts and on history
  // replay. A job result is not something the user said, so it never takes the
  // user bubble.
  const envelope = useMemo(() => parseSystemEnvelope(item.data.text), [item.data.text]);

  return (
    <View {...surfaceProps(hostFontEscape, promptRowAnchor(item.data.messageId))}>
      {envelope ? (
        <SystemCard envelope={envelope} tokens={tokens} />
      ) : (
        <UserMessage
          text={item.data.text}
          images={item.data.images}
          timestamp={timestamp}
          tokens={tokens}
          textScale={TEXT_SIZE_SCALE[preferences.textSize]}
          usage={observedLive ? usage : null}
          pending={running && !frozen}
        />
      )}
    </View>
  );
}
