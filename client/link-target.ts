/** Where a link written in Markdown leads. Pure, so plain Node can run it. */
import { resolveFilePath } from "./open-file";

export type LinkTarget =
  | { kind: "web"; url: string }
  | { kind: "file"; path: string; line?: number }
  /** An anchor, or a scheme the plugin does not open. */
  | { kind: "ignore" };

export function linkTarget(href: string, baseFolder: string | null | undefined): LinkTarget {
  const raw = href.trim();
  if (/^(https?|mailto):/i.test(raw)) return { kind: "web", url: raw };
  if (!raw || raw.startsWith("#")) return { kind: "ignore" };

  const local = raw.replace(/^file:\/\//i, "");
  if (local.includes("://")) return { kind: "ignore" };

  // `file.jl#L12` and `file.jl:12` point at a line. Other anchors are dropped.
  const line = /(?:#L|:)(\d+)(?:-L?\d+)?$/.exec(local)?.[1];
  let name = local.replace(/#.*$/, "");
  try {
    name = decodeURIComponent(name);
  } catch {
    // A lone `%` is part of the file name.
  }
  const path = resolveFilePath(baseFolder, name);
  if (!path) return { kind: "ignore" };
  return { kind: "file", path, ...(line ? { line: Number(line) } : {}) };
}
