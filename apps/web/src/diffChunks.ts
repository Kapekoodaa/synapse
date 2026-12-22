function quotedEnd(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === '"') return i;
  }
  return -1;
}

function decodeQuoted(raw: string): string | null {
  if (raw.length < 2 || raw[0] !== '"' || raw[raw.length - 1] !== '"') return null;
  const bytes: number[] = [];
  for (let i = 1; i < raw.length - 1; i++) {
    if (raw[i] !== "\\") {
      // core.quotePath=false can mix literal UTF-8 with escaped quotes.
      const start = i;
      while (i + 1 < raw.length - 1 && raw[i + 1] !== "\\") i++;
      for (const byte of new TextEncoder().encode(raw.slice(start, i + 1))) bytes.push(byte);
      continue;
    }
    const n = raw[++i];
    if (!n) return null;
    if (n >= "0" && n <= "7") {
      let oct = n;
      if (raw[i + 1] >= "0" && raw[i + 1] <= "7") oct += raw[++i];
      if (raw[i + 1] >= "0" && raw[i + 1] <= "7") oct += raw[++i];
      bytes.push(parseInt(oct, 8));
      continue;
    }
    const map: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, "\\": 92, a: 7, b: 8, f: 12, v: 11 };
    if (map[n] === undefined) return null;
    bytes.push(map[n]);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
}

function sidePath(value: string): string {
  return value.startsWith("a/") || value.startsWith("b/") ? value.slice(2) : value;
}

function stripCr(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function labeledPath(line: string, label: string): string | null {
  if (!line.startsWith(label)) return null;
  const rest = line.slice(label.length);
  if (!rest) return null;
  if (rest[0] === '"') return decodeQuoted(rest.trimEnd());
  return rest;
}

function parseDiffFilePath(raw: string): string | null {
  let text = raw;
  if (text.startsWith('"')) {
    const end = quotedEnd(text, 0);
    if (end < 0) return null;
    const decoded = decodeQuoted(text.slice(0, end + 1));
    if (decoded === null) return null;
    text = decoded;
  } else {
    const tab = text.indexOf("\t");
    if (tab !== -1) text = text.slice(0, tab);
  }
  if (text === "/dev/null") return text;
  return sidePath(text);
}

function headerSides(line: string): { a: string; b: string } | null {
  if (!line.startsWith("diff --git ")) return null;
  const rest = line.slice(11);
  if (!rest) return null;

  if (rest[0] === '"') {
    const endA = quotedEnd(rest, 0);
    if (endA < 0) return null;
    const a = decodeQuoted(rest.slice(0, endA + 1));
    if (a === null) return null;
    const after = rest.slice(endA + 1).trimStart();
    if (!after) return null;
    if (after[0] === '"') {
      const endB = quotedEnd(after, 0);
      if (endB < 0 || after.slice(endB + 1).trim()) return null;
      const b = decodeQuoted(after.slice(0, endB + 1));
      return b === null ? null : { a: sidePath(a), b: sidePath(b) };
    }
    if (!after.startsWith("b/")) return null;
    return { a: sidePath(a), b: sidePath(after) };
  }

  if (!rest.startsWith("a/")) return null;

  const quotedB = rest.indexOf(' "');
  if (quotedB !== -1) {
    const b = decodeQuoted(rest.slice(quotedB + 1).trimEnd());
    if (b === null) return null;
    return { a: rest.slice(2, quotedB), b: sidePath(b) };
  }

  let idx = rest.indexOf(" b/");
  let unique: { a: string; b: string } | null = null;
  let matches = 0;
  while (idx !== -1) {
    const a = rest.slice(2, idx);
    const b = rest.slice(idx + 3);
    if (a === b) return { a, b };
    matches++;
    unique = { a, b };
    idx = rest.indexOf(" b/", idx + 1);
  }
  return matches === 1 ? unique : null;
}

function chunkPath(lines: string[]): string | null {
  let renameTo: string | null = null;
  let plus: string | null = null;
  let minus: string | null = null;
  let plusDevNull = false;
  for (const line of lines) {
    // Inside a hunk, "+++ " and "--- " can be actual file contents.
    if (line.startsWith("@@")) break;
    const to = labeledPath(line, "rename to ") ?? labeledPath(line, "copy to ");
    if (to) renameTo = to;
    if (line.startsWith("+++ ")) {
      const path = parseDiffFilePath(line.slice(4));
      if (path === "/dev/null") plusDevNull = true;
      else if (path) plus = path;
    } else if (line.startsWith("--- ")) {
      const path = parseDiffFilePath(line.slice(4));
      if (path && path !== "/dev/null") minus = path;
    }
  }
  if (renameTo) return renameTo;
  if (plus) return plus;
  if (plusDevNull && minus) return minus;
  return headerSides(lines[0] ?? "")?.b ?? null;
}

export function diffChunks(diff: string): Map<string, string> | null {
  if (!diff) return new Map();
  const map = new Map<string, string>();
  const lines = diff.split("\n").map(stripCr);
  let buf: string[] = [];
  const flush = (): boolean => {
    if (!buf.length) return true;
    const path = chunkPath(buf);
    if (!path) return false;
    // Before the first commit Git returns staged and unstaged diffs separately.
    const previous = map.get(path);
    map.set(path, (previous ? previous + "\n" : "") + buf.join("\n"));
    buf = [];
    return true;
  };
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (!flush()) return null;
      buf = [line];
    } else if (buf.length) {
      buf.push(line);
    }
  }
  return flush() ? map : null;
}

export function selectDiff(diff: string, path: string): string | undefined {
  return diffChunks(diff)?.get(path);
}
