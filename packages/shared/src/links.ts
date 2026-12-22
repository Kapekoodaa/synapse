type ParsedLink = {
  target: string;
  label: string;
  start: number;
  end: number;
};

type Fence = {
  marker: "`" | "~";
  length: number;
};

export function parseLinks(text: string): ParsedLink[] {
  if (!text.includes("[[") || !text.includes("]]")) return [];
  const links: ParsedLink[] = [];
  let index = 0;
  let noLinkUntil = 0;
  let fence: Fence | null = null;

  while (index < text.length) {
    if (isAtLineStart(text, index)) {
      const fenceLine = readFenceLine(text, index);
      if (fence !== null) {
        if (fenceLine !== null && isClosingFence(fenceLine, fence)) {
          fence = null;
        }
        index = skipLine(text, index);
        continue;
      }
      if (fenceLine !== null && canOpenFence(fenceLine)) {
        fence = { marker: fenceLine.marker, length: fenceLine.length };
        index = skipLine(text, index);
        continue;
      }
    }

    if (text.charCodeAt(index) === 96 && !isEscaped(text, index)) {
      const runLength = countRun(text, index, "`");
      const codeEnd = findInlineCodeEnd(text, index + runLength, runLength);
      if (codeEnd !== -1) {
        index = codeEnd;
        continue;
      }
      index += runLength;
      continue;
    }

    if (
      index >= noLinkUntil &&
      text.charCodeAt(index) === 91 &&
      text.charCodeAt(index + 1) === 91 &&
      !isEscaped(text, index)
    ) {
      const link = tryParseLink(text, index);
      if (typeof link === "number") {
        // There is no closing delimiter on this line. Still process any code
        // spans, but don't scan the rest of the line again for each opener.
        noLinkUntil = link;
      } else if (link !== null) {
        links.push(link);
        index = link.end;
        continue;
      }
    }

    index += 1;
  }

  return links;
}

function tryParseLink(text: string, start: number): ParsedLink | number | null {
  let index = start + 2;

  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 10 || code === 13) {
      return index;
    }
    if (code === 93 && text.charCodeAt(index + 1) === 93) {
      const inner = text.slice(start + 2, index);
      const pipeIndex = inner.indexOf("|");
      const display = pipeIndex === -1 ? inner : inner.slice(0, pipeIndex);
      const label = pipeIndex === -1 ? display : inner.slice(pipeIndex + 1);
      const target = normalizeTarget(display);
      if (target.length === 0) {
        return null;
      }
      return { target, label, start, end: index + 2 };
    }
    index += 1;
  }

  return index;
}

function normalizeTarget(display: string): string {
  const hashIndex = display.indexOf("#");
  const withoutFragment = hashIndex === -1 ? display : display.slice(0, hashIndex);
  let target = withoutFragment.trim();
  if (target.length >= 3 && target.slice(-3).toLowerCase() === ".md") {
    target = target.slice(0, -3).trim();
  }
  return target;
}

function findInlineCodeEnd(text: string, from: number, runLength: number): number {
  let index = from;
  while (index < text.length) {
    if (text.charCodeAt(index) === 96) {
      const length = countRun(text, index, "`");
      if (length === runLength) {
        return index + length;
      }
      index += length;
      continue;
    }
    index += 1;
  }
  return -1;
}

function readFenceLine(
  text: string,
  lineStart: number,
): { marker: "`" | "~"; length: number; rest: string } | null {
  let index = lineStart;
  let spaces = 0;
  while (spaces < 4 && text.charCodeAt(index) === 32) {
    index += 1;
    spaces += 1;
  }
  if (spaces > 3) {
    return null;
  }

  const markerChar = text[index];
  if (markerChar !== "`" && markerChar !== "~") {
    return null;
  }

  const length = countRun(text, index, markerChar);
  if (length < 3) {
    return null;
  }

  const restStart = index + length;
  const lineEnd = findLineEnd(text, restStart);
  return {
    marker: markerChar,
    length,
    rest: text.slice(restStart, lineEnd),
  };
}

function canOpenFence(fenceLine: { marker: "`" | "~"; rest: string }): boolean {
  return fenceLine.marker === "~" || !fenceLine.rest.includes("`");
}

function isClosingFence(
  fenceLine: { marker: "`" | "~"; length: number; rest: string },
  open: Fence,
): boolean {
  if (fenceLine.marker !== open.marker || fenceLine.length < open.length) {
    return false;
  }
  for (let i = 0; i < fenceLine.rest.length; i += 1) {
    const code = fenceLine.rest.charCodeAt(i);
    if (code !== 32 && code !== 9) {
      return false;
    }
  }
  return true;
}

function isAtLineStart(text: string, index: number): boolean {
  if (index === 0) {
    return true;
  }
  const previous = text.charCodeAt(index - 1);
  if (previous === 10) {
    return true;
  }
  return previous === 13 && text.charCodeAt(index) !== 10;
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  let cursor = index - 1;
  while (cursor >= 0 && text.charCodeAt(cursor) === 92) {
    backslashes += 1;
    cursor -= 1;
  }
  return backslashes % 2 === 1;
}

function countRun(text: string, start: number, character: string): number {
  let index = start;
  while (index < text.length && text[index] === character) {
    index += 1;
  }
  return index - start;
}

function findLineEnd(text: string, start: number): number {
  let index = start;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 10 || code === 13) {
      break;
    }
    index += 1;
  }
  return index;
}

function skipLine(text: string, start: number): number {
  let index = findLineEnd(text, start);
  if (text.charCodeAt(index) === 13) {
    index += 1;
  }
  if (text.charCodeAt(index) === 10) {
    index += 1;
  }
  return index;
}
