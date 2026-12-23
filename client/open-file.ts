/**
 * The absolute path to open for the file named on a tool card, or null when
 * there is no real file behind the name (a virtual `xd://` style path, a
 * folder written with a final slash, or a relative path while the agent's
 * folder is still unknown). Paseo itself expands a leading `~/`.
 */
export function resolveFilePath(cwd: string | null | undefined, path: string): string | null {
  // A read can carry a line selector after the path, such as `a.jl:10-20`.
  const clean = path.trim().replace(/(:(raw|conflicts|\d[\d,+-]*))+$/, "");
  if (!clean || clean.includes("://") || /[\\/]$/.test(clean)) return null;
  if (/^(~|([a-zA-Z]:)?)[\\/]/.test(clean)) return collapseDots(clean);
  if (!cwd) return null;
  return collapseDots(`${cwd.replace(/[\\/]+$/, "")}/${clean}`);
}

/**
 * Removes `.` and `..` segments. Paseo compares the start of the path with the
 * workspace folder, so `../Other.jl/a.jl` must become a plain path first.
 */
function collapseDots(path: string): string {
  const [root = "", ...segments] = path.split(/[\\/]/);
  const kept: string[] = [];
  for (const segment of segments) {
    if (segment === "..") kept.pop();
    else if (segment !== "." && segment !== "") kept.push(segment);
  }
  return [root, ...kept].join("/");
}
