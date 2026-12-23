import type { PluginClientContext, PluginButtonRegistration } from "@getpaseo/plugin/client";
import { z } from "zod";
import { BeautifulChatSettingsPage } from "./client/settings-page";
import { JuliaFilePanel } from "./client/julia-file-panel";
import { ChangePanel } from "./client/change-panel";
import { MarkdownFilePanel } from "./client/markdown-file-panel";
import { embedFonts } from "./client/components/embed-fonts";
import { installFrostedGlass } from "./client/components/frosted";
import { installShimmer } from "./client/components/shimmer";
import { installPointerGlow } from "./client/components/glow";
import { installHostNoticeStyle } from "./client/components/host-notice";
import { installChatFind } from "./client/components/chat-find";
import { extractPromptImages } from "./client/prompt-images";
import {
  getEnhancerPreferences,
  subscribeEnhancerPreferences,
  updateEnhancerPreferences,
} from "./client/preferences";
import { closeToolGroup, noteGroupedToolCall } from "./client/tool-groups";
import { isGroupableToolKind, readToolCallFacts, toolKindFromFacts } from "./client/tool-kind";
import {
  LiveToolCallRenderer,
  LiveReasoningRenderer,
  LiveTodoRenderer,
  LiveUserMessageRenderer,
  LiveNoticeRenderer,
  LiveAssistantRenderer,
} from "./client/live-renderers";

type JsonValue = boolean | null | number | string | JsonValue[] | { [key: string]: JsonValue };

function toJsonValue(value: unknown): JsonValue {
  return value as JsonValue;
}

export default function contribute(client: PluginClientContext) {
  // Install the bundled faces before any surface paints.
  const removeFonts = embedFonts();
  const removeFrost = installFrostedGlass();
  const removeShimmer = installShimmer();
  const removeGlow = installPointerGlow();
  // The host draws  rows itself; this only re-chromes them.
  const removeNoticeStyle = installHostNoticeStyle();
  // Paseo's Ctrl+F cannot reveal rows this plugin draws; this bar can.
  const removeChatFind = installChatFind();

  // Paseo's file viewer has no Julia colours, so `.jl` tabs are drawn here.
  // Older apps cannot take file panels and keep their own viewer.
  const removeJuliaPanel = client.addFilePanel?.({
    id: "julia",
    title: "Julia",
    icon: "FileCode",
    files: { extensions: ["jl"] },
    Component: JuliaFilePanel,
  });

  // A rendered `.md` view whose file links work. Paseo asks which viewer to use.
  const removeMarkdownPanel = client.addFilePanel?.({
    id: "markdown",
    title: "Markdown with links",
    icon: "FileText",
    files: { extensions: ["md", "markdown"] },
    Component: MarkdownFilePanel,
  });

  // The tab an edit card opens: the whole file with the change in place. Its
  // params cannot be empty, so it never shows in the new-tab menus.
  const removeChangePanel = client.addWorkspacePanel?.({
    id: "changes",
    title: "Changes",
    icon: "FileDiff",
    params: z.object({ path: z.string(), diff: z.string() }),
    identity: (params: { path: string }) => params.path,
    Component: ChangePanel,
  });

  // Configuration lives in the host Settings area. The plugin has no showcase
  // surface or Command Center item.
  client.addSettingsScreen({
    id: "chat-presentation",
    title: "Chat presentation",
    icon: "Blocks",
    Component: BeautifulChatSettingsPage,
  });

  // The auto-expand switch, one press away next to the chat input. One pill
  // per agent chat: the pill follows the agent list, so a chat that opens
  // later gets its pill too, and an archived chat loses it. The label
  // carries the state; the title is the long name for accessibility. A
  // daemon that cannot answer the agent list leaves the settings toggle as
  // the other way in, which always works.
  const pills = new Map<string, PluginButtonRegistration>();
  let pillsDisposed = false;
  const autoExpandTitle = () =>
    `Auto-expand small cards: ${getEnhancerPreferences().autoExpandSmallCards ? "ON" : "OFF"}`;
  const autoExpandLabel = () =>
    `Auto-expand: ${getEnhancerPreferences().autoExpandSmallCards ? "ON" : "OFF"}`;
  const toggleAutoExpand = () => {
    updateEnhancerPreferences({
      autoExpandSmallCards: !getEnhancerPreferences().autoExpandSmallCards,
    });
  };
  const syncPills = () => {
    for (const pill of pills.values()) {
      pill.update({ title: autoExpandTitle(), label: autoExpandLabel() });
    }
  };
  // The fields the pill decision reads, so both the list entry and the
  // update event feed the same function.
  interface PillAgentSource {
    id: string;
    workspaceId?: string | null;
    archivedAt?: string | null;
  }
  const upsertPill = (agent: PillAgentSource) => {
    const existing = pills.get(agent.id);
    // An archived chat keeps its history but needs no input-side switch, and
    // an agent outside a workspace has no composer to pin the pill to.
    if (!agent.workspaceId || agent.archivedAt) {
      existing?.remove();
      pills.delete(agent.id);
      return;
    }
    if (existing) return;
    pills.set(
      agent.id,
      client.addComposerPill({
        id: `auto-expand-small-cards-${agent.id}`,
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        button: {
          title: autoExpandTitle(),
          label: autoExpandLabel(),
          icon: "UnfoldVertical",
          behavior: { kind: "action", onPress: toggleAutoExpand },
        },
      }),
    );
  };
  const removeAgentSubscription = client.paseo.agents.subscribe((update) => {
    if (update.kind === "remove") {
      pills.get(update.agentId)?.remove();
      pills.delete(update.agentId);
    } else {
      upsertPill(update.agent);
    }
  });
  void client.paseo.agents
    .list()
    .then((agents) => {
      if (pillsDisposed) return;
      for (const entry of agents.entries) upsertPill(entry.agent);
    })
    .catch(() => {
      // The settings toggle remains the other way in.
    });
  // The settings page and the pill must not drift apart: every preference
  // change repaints the labels.
  const removePreferenceSync = subscribeEnhancerPreferences(syncPills);

  // Live chat timeline interception: render real tool calls, reasoning, and todos with enhanced UI.
  const removeToolTransformer = client.addTimelineTransformer({
    id: "omp-enhanced-tool-call",
    query: { itemType: "tool_call" },
    transform({ item, phase }) {
      if (item.type !== "tool_call") return undefined;
      const detail = toJsonValue(item.detail) as Record<string, unknown>;
      // Grouping: consecutive work calls (shell, reads, MCP, ...) fold into one
      // card. The kind is decided by the one classifier the renderer also uses.
      // Roles are memoized per call id: the item's content changes while it
      // streams, so this transform re-runs, and only the payload may refresh.
      // The preference is read here, like `assistantMarkdown`: it applies to
      // new items, and cached items keep their shape until a reload.
      const kind = toolKindFromFacts(item.name.toLowerCase(), readToolCallFacts(detail)) ?? "bash";
      let group: { id: string; role: "head" | "member" } | undefined;
      if (!getEnhancerPreferences().groupWorkCalls || !isGroupableToolKind(kind)) {
        // A standalone card is its own boundary: the next work call opens a
        // fresh group. `hub` stays standalone on purpose; its card's effect is
        // the only source of the running-jobs dock.
        closeToolGroup();
      } else if (item.callId) {
        const assignment = noteGroupedToolCall(item.callId, {
          name: item.name,
          status: item.status,
          detail,
          error: item.error ? String(item.error) : null,
          phase,
        });
        group = { id: assignment.groupId, role: assignment.role };
      } else {
        closeToolGroup();
      }
      return {
        items: [
          {
            type: "plugin" as const,
            kind: "omp-tool-call",
            version: 1,
            data: {
              name: item.name,
              status: item.status,
              detail: toJsonValue(detail),
              ...(item.callId ? { callId: item.callId } : {}),
              ...(group ? { group } : {}),
              error: item.error ? String(item.error) : null,
              phase,
            },
          },
        ],
      };
    },
  });

  const removeToolRenderer = client.addTimelineRenderer({
    kind: "omp-tool-call",
    version: 1,
    schema: z.object({
      name: z.string(),
      status: z.string(),
      detail: z.record(z.string(), z.unknown()).optional(),
      callId: z.string().optional(),
      group: z
        .object({
          id: z.string(),
          role: z.enum(["head", "member"]),
        })
        .optional(),
      error: z.string().nullable().optional(),
      phase: z.string().optional(),
    }),
    Component: LiveToolCallRenderer,
  });

  const removeReasoningTransformer = client.addTimelineTransformer({
    id: "omp-enhanced-reasoning",
    query: { itemType: "reasoning" },
    transform({ item, phase }) {
      if (item.type !== "reasoning") return undefined;
      // Any card that is not a work tool call ends the current group.
      closeToolGroup();
      return {
        items: [
          {
            type: "plugin" as const,
            kind: "omp-reasoning",
            version: 1,
            data: {
              text: item.text,
              phase,
            },
          },
        ],
      };
    },
  });

  const removeReasoningRenderer = client.addTimelineRenderer({
    kind: "omp-reasoning",
    version: 1,
    schema: z.object({
      text: z.string(),
      phase: z.string().optional(),
    }),
    Component: LiveReasoningRenderer,
  });

  const removeTodoTransformer = client.addTimelineTransformer({
    id: "omp-enhanced-todo",
    query: { itemType: "todo" },
    transform({ item, phase }) {
      if (item.type !== "todo") return undefined;
      closeToolGroup();
      return {
        items: [
          {
            type: "plugin" as const,
            kind: "omp-todo",
            version: 1,
            data: {
              items: toJsonValue(item.items),
              phase,
            },
          },
        ],
      };
    },
  });

  const removeTodoRenderer = client.addTimelineRenderer({
    kind: "omp-todo",
    version: 1,
    schema: z.object({
      items: z.array(z.record(z.string(), z.unknown())),
      phase: z.string().optional(),
    }),
    Component: LiveTodoRenderer,
  });

  const removeUserTransformer = client.addTimelineTransformer({
    id: "omp-enhanced-user-message",
    query: { itemType: "user_message" },
    transform({ item }) {
      if (item.type !== "user_message") return undefined;
      // The boundary closes the group even when the bubble itself is left to
      // the host: what breaks a run is the turn, not who draws it.
      closeToolGroup();
      // The host strips images while mapping the stream item, so an enhanced
      // bubble would silently swallow a pasted screenshot. The preference lets
      // the reader trade the bubble for the host's image previews.
      if (!getEnhancerPreferences().enhancedUserBubble) return undefined;
      const images = extractPromptImages(item);
      // Replacing the item drops whatever this renderer does not carry, so a
      // message with an attachment it cannot show is left to the host.
      if (images.hasUnrenderable) return undefined;
      // `messageId` rides along so the renderer can carry the host's own
      // `data-history-row-id`, which is the id the chat outline scrolls to.
      // Replacing the item leaves the outline nothing to find otherwise.
      return {
        items: [
          {
            type: "plugin" as const,
            kind: "omp-user-message",
            version: 1,
            data: toJsonValue({
              text: item.text,
              ...(images.uris.length > 0 ? { images: images.uris } : {}),
              ...(item.messageId ? { messageId: item.messageId } : {}),
            }),
          },
        ],
      };
    },
  });

  const removeUserRenderer = client.addTimelineRenderer({
    kind: "omp-user-message",
    version: 1,
    schema: z.object({
      text: z.string(),
      images: z.array(z.string()).optional(),
      messageId: z.string().optional(),
    }),
    Component: LiveUserMessageRenderer,
  });

  // The assistant's reply. The preference is read inside `transform` so a
  // change takes effect on the next message without a plugin reload, and a
  // reply the plugin should not own is left to the host.
  const removeAssistantTransformer = client.addTimelineTransformer({
    id: "omp-enhanced-assistant",
    query: { itemType: "assistant_message" },
    transform({ item }) {
      if (item.type !== "assistant_message") return undefined;
      closeToolGroup();
      if (!getEnhancerPreferences().assistantMarkdown) return undefined;
      if (!item.text.trim()) return undefined;
      return {
        items: [
          {
            type: "plugin" as const,
            kind: "omp-assistant",
            version: 1,
            data: { text: item.text },
          },
        ],
      };
    },
  });

  const removeAssistantRenderer = client.addTimelineRenderer({
    kind: "omp-assistant",
    version: 1,
    schema: z.object({ text: z.string() }),
    Component: LiveAssistantRenderer,
  });

  // Only `error` is intercepted here. Paseo 0.8 accepts transformers for
  // user_message, assistant_message, reasoning, tool_call, todo, error, and
  // compaction; `notification` — the ⓘ row a finished background job produces —
  // is not on that list, and registering it throws. Every contribution in this
  // function shares one call frame, so that throw drops every renderer the
  // plugin installs and the whole chat falls back to native styling. Add the
  // notification transformer the day the host accepts the type, not before.

  const removeErrorTransformer = client.addTimelineTransformer({
    id: "omp-enhanced-error",
    query: { itemType: "error" },
    transform({ item }) {
      if (item.type !== "error") return undefined;
      closeToolGroup();
      return {
        items: [
          {
            type: "plugin" as const,
            kind: "omp-notice",
            version: 1,
            data: { level: "error", message: item.message, fatal: true },
          },
        ],
      };
    },
  });

  const removeNoticeRenderer = client.addTimelineRenderer({
    kind: "omp-notice",
    version: 1,
    schema: z.object({
      level: z.string(),
      message: z.string(),
      fatal: z.boolean().optional(),
    }),
    Component: LiveNoticeRenderer,
  });

  // A compaction row is on the transformer-accepted list (unlike
  // `notification`), so it can serve as a group boundary. Returning undefined
  // leaves the row to the host; only the boundary matters here.
  const removeCompactionTransformer = client.addTimelineTransformer({
    id: "omp-compaction-boundary",
    query: { itemType: "compaction" },
    transform() {
      closeToolGroup();
      return undefined;
    },
  });

  return () => {
    pillsDisposed = true;
    removeAgentSubscription();
    removePreferenceSync();
    for (const pill of pills.values()) pill.remove();
    removeFonts();
    removeFrost();
    removeShimmer();
    removeGlow();
    removeNoticeStyle();
    removeChatFind();
    removeJuliaPanel?.();
    removeChangePanel?.();
    removeMarkdownPanel?.();
    removeToolTransformer();
    removeToolRenderer();
    removeReasoningTransformer();
    removeReasoningRenderer();
    removeTodoTransformer();
    removeTodoRenderer();
    removeUserTransformer();
    removeUserRenderer();
    removeAssistantTransformer();
    removeAssistantRenderer();
    removeErrorTransformer();
    removeNoticeRenderer();
    removeCompactionTransformer();
  };
}
