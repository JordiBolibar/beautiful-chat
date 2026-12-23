import { useRpc, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { useCallback } from "react";
import { statPathRpc } from "../shared/file-rpc";

// Apps older than the workspace layout API cannot open tabs.
const useOptionalWorkspaceLayout =
  typeof useWorkspaceLayout === "function" ? useWorkspaceLayout : () => null;

export type OpenResult =
  | { status: "opened" }
  /** This app cannot open tabs. */
  | { status: "unsupported" }
  /** Nothing was opened, because the tab would be empty or broken. */
  | { status: "refused"; message: string };

/**
 * Opens a file in a Paseo tab, after checking that it exists. With a diff, the
 * changes tab is used.
 */
export function useOpenFile(workspaceId: string | null | undefined) {
  const layout = useOptionalWorkspaceLayout(workspaceId ?? "");
  const statPath = useRpc(statPathRpc);

  return useCallback(
    async (path: string, options: { diff?: string; line?: number } = {}): Promise<OpenResult> => {
      if (!layout || !workspaceId) return { status: "unsupported" };
      const { diff, line } = options;
      try {
        const { kind } = await statPath({ path });
        if (kind === "missing") return { status: "refused", message: `File not found: ${path}` };
        if (kind === "directory") return { status: "refused", message: `This is a folder: ${path}` };

        // The diff is stored with the tab, so a very large one opens the plain file.
        const showChange = diff !== undefined && diff.length < 200_000 && /^@@ -\d/m.test(diff);
        layout.open(
          showChange
            ? { panelId: "changes", params: { path, diff } }
            : { panelId: "paseo/file", params: { path, ...(line ? { lineStart: line } : {}) } },
        );
        return { status: "opened" };
      } catch (error) {
        console.warn("[beautiful-chat] could not open a file tab", error);
        return { status: "refused", message: `Could not open ${path}` };
      }
    },
    [layout, workspaceId, statPath],
  );
}
