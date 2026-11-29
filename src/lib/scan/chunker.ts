export interface TextChunk {
  index: number;
  /** UTF-16 offset of the chunk's first character in the original text. */
  start: number;
  /** UTF-16 offset just after the chunk's last character. */
  end: number;
  text: string;
}

export interface ChunkOptions {
  chunkSize: number;
  overlap: number;
}

const PARAGRAPH_BREAK = /\n\s*\n/g;
const SENTENCE_BREAK = /[.!?\u3002\u2026]["')\]]*\s/g;

/** Finds the last break (paragraph, line, sentence, space) inside [from, to]. */
function findBreak(text: string, from: number, to: number): number {
  const window = text.slice(from, to);

  const lastMatchEnd = (pattern: RegExp): number => {
    let end = -1;
    pattern.lastIndex = 0;
    for (let match = pattern.exec(window); match; match = pattern.exec(window)) {
      end = match.index + match[0].length;
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
    return end;
  };

  for (const pattern of [PARAGRAPH_BREAK, /\n/g, SENTENCE_BREAK, /\s/g]) {
    const end = lastMatchEnd(pattern);
    if (end > 0) return from + end;
  }
  return -1;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Splits a long text into overlapping chunks without ever dropping a character.
 *
 * - Every position of the original text belongs to at least one chunk.
 * - Chunks end at a paragraph, line, sentence or word boundary when one exists
 *   in the last 30% of the window, otherwise at the hard size limit.
 * - Neighbouring chunks overlap by roughly `overlap` characters so a sentence
 *   cut at a boundary is still seen whole by one chunk.
 * - Offsets are UTF-16 indices into the ORIGINAL string, so evidence found in a
 *   chunk can be mapped back exactly.
 */
export function chunkText(text: string, { chunkSize, overlap }: ChunkOptions): TextChunk[] {
  if (chunkSize < 100) throw new RangeError("chunkSize must be at least 100");
  if (overlap < 0 || overlap >= chunkSize / 2) {
    throw new RangeError("overlap must be >= 0 and smaller than half of chunkSize");
  }

  if (text.length <= chunkSize) {
    return text.length === 0 ? [] : [{ index: 0, start: 0, end: text.length, text }];
  }

  const chunks: TextChunk[] = [];
  let start = 0;

  while (start < text.length) {
    let end = Math.min(start + chunkSize, text.length);

    if (end < text.length) {
      const breakAt = findBreak(text, start + Math.floor(chunkSize * 0.7), end);
      if (breakAt > start) end = breakAt;
      if (isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
    }

    chunks.push({ index: chunks.length, start, end, text: text.slice(start, end) });
    if (end >= text.length) break;

    // Next chunk starts `overlap` characters back, snapped forward to a word start.
    let next = Math.max(end - overlap, start + 1);
    while (next < end && !/\s/.test(text.charAt(next - 1)) && next - (end - overlap) < 200) next += 1;
    if (isLowSurrogate(text.charCodeAt(next))) next += 1;
    start = Math.min(next, end);
  }

  return chunks;
}
