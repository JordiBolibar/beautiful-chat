import { useCallback, useEffect, useState } from "react";
import { openLink } from "./components/open-link";
import { linkTarget } from "./link-target";
import { useOpenFile } from "./use-open-file";

/** How long the message about a broken link stays on screen. */
const NOTICE_MS = 6000;

/**
 * The press handler for links in Markdown. Web links go to the browser, file
 * links to a tab. A link to a file that does not exist shows `notice` instead.
 */
export function useMarkdownLinks(
  workspaceId: string | null | undefined,
  baseFolder: string | null | undefined,
) {
  const openFile = useOpenFile(workspaceId);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const press = useCallback(
    (href: string) => {
      const target = linkTarget(href, baseFolder);
      if (target.kind === "web") openLink(target.url);
      if (target.kind !== "file") return;
      setNotice(null);
      void openFile(target.path, { line: target.line }).then((result) => {
        if (result.status === "refused") setNotice(result.message);
        if (result.status === "unsupported") setNotice("This app cannot open file tabs");
      });
    },
    [baseFolder, openFile],
  );

  return { press, notice };
}
