/**
 * Puts the change of an edit card back into the whole file.
 *
 * Pure functions only, so they can be run with plain Node.
 */

export interface ChangeRow {
  /** `note` is a message row, not a line of the file. */
  kind: "same" | "add" | "remove" | "note";
  text: string;
  oldNumber?: number;
  newNumber?: number;
  /** The part of the line that really changed, as character positions. */
  mark?: [number, number];
}

export interface ChangeView {
  rows: ChangeRow[];
  /** One entry per block of changed rows: first row and number of rows. */
  blocks: Array<{ start: number; length: number }>;
  added: number;
  removed: number;
  /** Changes that could not be found in the current file. */
  unplaced: number;
}

interface Hunk {
  newStart: number;
  oldLines: string[];
  newLines: string[];
}

/** Above this many cell comparisons the line diff is not worth its memory. */
const MAX_DIFF_CELLS = 4_000_000;

export function splitFileLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  // A final newline ends the last line, it does not start a new one.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function parseHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  let hunk: Hunk | null = null;
  const lines = diff.replace(/\r\n/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();

  for (const line of lines) {
    // Paseo cuts a long diff and adds this marker.
    if (line.includes("…[truncated")) break;
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      hunk = { newStart: Number(header[1]), oldLines: [], newLines: [] };
      hunks.push(hunk);
    } else if (/^(diff |Index: |={5})/.test(line)) {
      hunk = null;
    } else if (!hunk || line.startsWith("\\")) {
      continue;
    } else if (line.startsWith("+")) {
      hunk.newLines.push(line.slice(1));
    } else if (line.startsWith("-")) {
      hunk.oldLines.push(line.slice(1));
    } else {
      hunk.oldLines.push(line.slice(1));
      hunk.newLines.push(line.slice(1));
    }
  }
  return hunks;
}

interface Placement {
  start: number;
  length: number;
  oldLines: string[];
}

/**
 * Finds the new side of a hunk in the file. The first try compares whole lines.
 * The second one allows the first and last line to be only a part of a file
 * line, because an edit tool can replace text in the middle of a line.
 */
function locate(file: string[], hunk: Hunk, from: number): Placement | null {
  const wanted = hunk.newLines;
  const count = wanted.length;
  if (count === 0 || (count === 1 && wanted[0] === "")) return null;
  const hint = hunk.newStart - 1;

  const nearest = (matches: (at: number) => boolean): number => {
    let best = -1;
    for (let at = from; at + count <= file.length; at++) {
      if (matches(at) && (best === -1 || Math.abs(at - hint) < Math.abs(best - hint))) best = at;
    }
    return best;
  };

  const exact = nearest((at) => wanted.every((line, offset) => file[at + offset] === line));
  if (exact !== -1) return { start: exact, length: count, oldLines: hunk.oldLines };

  // A very short piece of text would match almost anywhere.
  if (wanted.join("").trim().length < 3) return null;

  const first = wanted[0] ?? "";
  const last = wanted[count - 1] ?? "";
  const partial = nearest((at) => {
    if (count === 1) return (file[at] ?? "").includes(first);
    return (
      (file[at] ?? "").endsWith(first) &&
      (file[at + count - 1] ?? "").startsWith(last) &&
      wanted.slice(1, -1).every((line, offset) => file[at + offset + 1] === line)
    );
  });
  if (partial === -1) return null;

  const head = file[partial] ?? "";
  const tail = file[partial + count - 1] ?? "";
  const cut = count === 1 ? head.indexOf(first) : head.length - first.length;
  const prefix = head.slice(0, cut);
  const suffix = count === 1 ? head.slice(cut + first.length) : tail.slice(last.length);
  const oldLines = hunk.oldLines.length > 0 ? [...hunk.oldLines] : [""];
  oldLines[0] = prefix + oldLines[0];
  oldLines[oldLines.length - 1] += suffix;
  return { start: partial, length: count, oldLines };
}

/**
 * Finds where removed text was. A removal leaves nothing to search for in the
 * file, so the lines around it are taken from the last committed version.
 */
function locateRemoval(file: string[], committed: string[], hunk: Hunk): Placement | null {
  if (hunk.newLines.join("") !== "") return null;
  const removed = [...hunk.oldLines];
  while (removed.length > 0 && removed[removed.length - 1] === "") removed.pop();
  const first = removed[0];
  if (first === undefined) return null;

  const at = committed.findIndex((_, i) =>
    removed.every((line, offset) => committed[i + offset] === line),
  );
  if (at === -1) {
    // Only a part of one line was removed.
    const whole = removed.length === 1 ? committed.find((line) => line.includes(first)) : undefined;
    if (whole === undefined) return null;
    const start = file.indexOf(whole.replace(first, ""));
    return start === -1 ? null : { start, length: 1, oldLines: [whole] };
  }

  // The removed lines are still there, so this is not the place of a removal.
  const stillThere = (start: number) =>
    removed.every((line, offset) => file[start + offset] === line);
  const matches = (from: number, lines: string[]) =>
    from >= 0 && lines.every((line, offset) => file[from + offset] === line);

  // Up to three lines on each side. Fewer are tried if those changed too.
  for (let size = 3; size > 0; size--) {
    const before = committed.slice(Math.max(0, at - size), at);
    const after = committed.slice(at + removed.length, at + removed.length + size);
    const usable = (lines: string[]) => lines.join("").trim() !== "";
    let best = -1;
    let bestScore = 0;
    for (let start = 0; start <= file.length; start++) {
      if (stillThere(start)) continue;
      const above = usable(before) && matches(start - before.length, before);
      const below = usable(after) && matches(start, after);
      const score = Number(above) + Number(below);
      const closer = Math.abs(start - at) < Math.abs(best - at);
      if (score > bestScore || (score === bestScore && score > 0 && closer)) {
        best = start;
        bestScore = score;
      }
    }
    if (best !== -1) return { start: best, length: 0, oldLines: removed };
  }
  return null;
}

/** A line diff: unchanged lines stay, the others are removed or added. */
export function diffLines(before: string[], after: string[]): ChangeRow[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail++;
  }
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);

  const middle: ChangeRow[] = [];
  if (a.length * b.length > MAX_DIFF_CELLS) {
    for (const text of a) middle.push({ kind: "remove", text });
    for (const text of b) middle.push({ kind: "add", text });
  } else {
    // Longest common subsequence, filled from the end.
    const width = b.length + 1;
    const table = new Int32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        table[i * width + j] =
          a[i] === b[j]
            ? (table[(i + 1) * width + j + 1] ?? 0) + 1
            : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        middle.push({ kind: "same", text: b[j] ?? "" });
        i++;
        j++;
      } else if (
        i < a.length &&
        (j >= b.length || (table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0))
      ) {
        middle.push({ kind: "remove", text: a[i++] ?? "" });
      } else {
        middle.push({ kind: "add", text: b[j++] ?? "" });
      }
    }
  }

  const same = (text: string): ChangeRow => ({ kind: "same", text });
  return [
    ...before.slice(0, head).map(same),
    ...middle,
    ...after.slice(after.length - tail).map(same),
  ];
}

/** Marks the words that differ between a removed line and the line that replaced it. */
function markPair(removed: ChangeRow, added: ChangeRow): void {
  const a = removed.text;
  const b = added.text;
  const limit = Math.min(a.length, b.length);
  let head = 0;
  while (head < limit && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < limit - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  // Do not cut a word in two.
  const word = /\w/;
  while (head > 0 && word.test(a[head - 1] ?? "") && word.test(a[head] ?? b[head] ?? "")) head--;
  while (tail > 0 && word.test(a[a.length - tail] ?? "") && word.test(a[a.length - tail - 1] ?? "")) {
    tail--;
  }
  // Two lines with little in common are clearer without word marks.
  if (head + tail < Math.max(a.length, b.length) * 0.3) return;
  if (a.length - tail > head) removed.mark = [head, a.length - tail];
  if (b.length - tail > head) added.mark = [head, b.length - tail];
}

function findBlocks(rows: ChangeRow[]): ChangeView["blocks"] {
  const blocks: ChangeView["blocks"] = [];
  for (let at = 0; at < rows.length; at++) {
    const kind = rows[at]?.kind;
    if (kind !== "add" && kind !== "remove") continue;
    let end = at;
    while (rows[end]?.kind === "add" || rows[end]?.kind === "remove") end++;
    blocks.push({ start: at, length: end - at });

    const block = rows.slice(at, end);
    const removed = block.filter((row) => row.kind === "remove");
    const added = block.filter((row) => row.kind === "add");
    for (let pair = 0; pair < Math.min(removed.length, added.length); pair++) {
      markPair(removed[pair]!, added[pair]!);
    }
    at = end - 1;
  }
  return blocks;
}

export function buildChangeView(
  fileText: string,
  diff: string,
  committedText?: string | null,
): ChangeView {
  const file = splitFileLines(fileText);
  const committed = typeof committedText === "string" ? splitFileLines(committedText) : [];
  const placed: Placement[] = [];
  const lost: Hunk[] = [];
  let from = 0;
  for (const hunk of parseHunks(diff)) {
    const placement = locate(file, hunk, from) ?? locateRemoval(file, committed, hunk);
    if (!placement) {
      lost.push(hunk);
      continue;
    }
    placed.push(placement);
    from = Math.max(from, placement.start + placement.length);
  }
  // A removal can be found above an earlier change.
  placed.sort((a, b) => a.start - b.start);

  const rows: ChangeRow[] = [];
  let oldNumber = 1;
  let newNumber = 1;
  const push = (row: ChangeRow) => {
    if (row.kind !== "add") row.oldNumber = oldNumber++;
    if (row.kind !== "remove") row.newNumber = newNumber++;
    rows.push(row);
  };

  // Changes that are not in the file any more are shown first, without numbers.
  if (lost.length > 0) {
    rows.push({ kind: "note", text: "These changes could not be placed in the current file" });
    for (const hunk of lost) rows.push(...diffLines(hunk.oldLines, hunk.newLines));
    rows.push({ kind: "note", text: "Current file" });
  }

  let at = 0;
  for (const placement of placed) {
    while (at < placement.start) push({ kind: "same", text: file[at++] ?? "" });
    const newLines = file.slice(placement.start, placement.start + placement.length);
    for (const row of diffLines(placement.oldLines, newLines)) push(row);
    at = placement.start + placement.length;
  }
  while (at < file.length) push({ kind: "same", text: file[at++] ?? "" });

  return {
    blocks: findBlocks(rows),
    rows,
    added: rows.filter((row) => row.kind === "add").length,
    removed: rows.filter((row) => row.kind === "remove").length,
    unplaced: lost.length,
  };
}
