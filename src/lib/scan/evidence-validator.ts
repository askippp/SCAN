import { INDICATOR_DEFINITIONS } from "./indicators.ts";
import {
  GeminiFindingLenientSchema,
  type Confidence,
  type TextIndicatorCategory,
} from "./schemas.ts";
import type { EvidencePosition, IndicatorFinding } from "./types.ts";

export type RejectionReason =
  | "invalid_structure"
  | "evidence_too_short"
  | "evidence_not_found"
  | "evidence_not_relevant"
  | "duplicate";

export interface RejectedFinding {
  category: string;
  reason: RejectionReason;
}

export interface ValidationOutcome {
  valid: IndicatorFinding[];
  rejected: RejectedFinding[];
}

const MIN_SEGMENT_LENGTH = 3;
const MAX_EXPLANATION_LENGTH = 400;

/**
 * Keyword gates: the quoted evidence must contain at least one word that makes
 * sense for the claimed category. This blocks an AI from attaching a genuine
 * but unrelated sentence to an indicator. Categories that cannot be judged
 * from vocabulary (impersonation, manipulation, other) are checked for
 * existence in the input only.
 */
const RELEVANCE_PATTERNS: Partial<Record<TextIndicatorCategory, RegExp>> = {
  credential_request:
    /(otp|pin|password|passcode|kata\s*sandi|sandi|cvv|cvc|kode|code|token|verifikasi|verification|login|log\s*in|masuk|username|user\s*id|akun|account|nomor\s*kartu|card\s*number|data\s*diri)/i,
  sensitive_info_request:
    /(ktp|nik|identit|kartu|card|nomor|number|rekening|account|alamat|address|tanggal\s*lahir|birth|data|informasi|information|selfie|foto|ibu\s*kandung|mother|npwp|paspor|passport|saldo|balance|ssn)/i,
  urgency:
    /(segera|sekarang|hari\s*ini|secepat|cepat|batas|terakhir|jam|menit|detik|hours?|minutes?|today|now|immediately|urgent|asap|expire|kadaluarsa|kedaluwarsa|deadline|within|dalam\s*waktu|\d+\s*(hari|days?)|limited|buruan|jangan\s*sampai|last\s*chance|final)/i,
  threat_consequence:
    /(blokir|block|suspend|ditangguhkan|nonaktif|dinonaktifkan|deactivat|ditutup|closed|close|dihapus|delete|denda|fine|penalty|sanksi|hukum|legal|polisi|police|arrest|ditangkap|pidana|tuntut|terkunci|locked|kehilangan|lose|hangus|cancel|dibatalkan|penutupan|terminate|expire)/i,
  suspicious_link:
    /(https?:\/\/|www\.|[a-z0-9-]+\.[a-z]{2,}|klik|click|tautan|link|tap)/i,
};

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/** Removes invisible characters and normalises width/compatibility forms. */
export function normalizeForMatching(value: string): string {
  return value.normalize("NFKC").replace(ZERO_WIDTH, "");
}

/**
 * Normalised copy of a text plus, for every normalised character, the range it
 * came from in the ORIGINAL text. This lets a match be reported with exact
 * original character positions even after normalisation.
 */
export interface SearchIndex {
  original: string;
  text: string;
  starts: number[];
  ends: number[];
}

export function buildSearchIndex(original: string): SearchIndex {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const pieces: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];

  for (const { segment, index } of segmenter.segment(original)) {
    const normalized = normalizeForMatching(segment);
    for (let i = 0; i < normalized.length; i++) {
      starts.push(index);
      ends.push(index + segment.length);
    }
    pieces.push(normalized);
  }
  return { original, text: pieces.join(""), starts, ends };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wordToPattern(word: string): string {
  let pattern = "";
  for (const char of word) {
    if (/['\u2018\u2019`\u00B4]/u.test(char)) pattern += "['\u2018\u2019`\u00B4]";
    else if (/["\u201C\u201D\u201E]/u.test(char)) pattern += "[\"\u201C\u201D\u201E]";
    else pattern += escapeRegExp(char);
  }
  return pattern;
}

/** Builds a regex for one evidence segment: case-insensitive, whitespace-flexible. */
function segmentToRegExp(segment: string): RegExp {
  const body = segment.split(/\s+/u).filter(Boolean).map(wordToPattern).join("\\s+");
  const startsAlnum = /^[\p{L}\p{N}]/u.test(segment);
  const endsAlnum = /[\p{L}\p{N}]$/u.test(segment);
  const before = startsAlnum ? "(?<![\\p{L}\\p{N}])" : "";
  const after = endsAlnum ? "(?![\\p{L}\\p{N}])" : "";
  return new RegExp(`${before}${body}${after}`, "giu");
}

function splitEvidence(evidence: string): string[] {
  return normalizeForMatching(evidence)
    .split(/\s*(?:\.{3}|\u2026)\s*/u)
    .map((segment) =>
      segment
        .trim()
        .replace(/^["'\u201C\u201D\u2018\u2019]+|["'\u201C\u201D\u2018\u2019]+$/gu, "")
        .trim(),
    )
    .filter((segment) => segment.length >= MIN_SEGMENT_LENGTH);
}

export type EvidenceLookup =
  | { found: true; text: string; position: EvidencePosition }
  | { found: false; reason: "evidence_too_short" | "evidence_not_found" };

interface RawMatch {
  from: number;
  to: number;
}

/** Index of the first normalised char whose original start is >= `offset`. */
function firstIndexAtOrAfter(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((starts[mid] as number) < offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Index just after the last normalised char whose original end is <= `offset`. */
function lastIndexAtOrBefore(ends: readonly number[], offset: number): number {
  let low = 0;
  let high = ends.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((ends[mid] as number) <= offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

function matchSegments(
  index: SearchIndex,
  regexes: readonly RegExp[],
  lo: number,
  hi: number,
): RawMatch[] | null {
  const matches: RawMatch[] = [];
  let cursor = lo;
  for (const regex of regexes) {
    regex.lastIndex = cursor;
    const match = regex.exec(index.text);
    if (!match || match.index + match[0].length > hi) return null;
    matches.push({ from: match.index, to: match.index + match[0].length });
    cursor = match.index + match[0].length;
  }
  return matches;
}

/**
 * Looks for the AI's quote in the original text. Matching ignores case,
 * whitespace differences and quote style, but NOT wording: a paraphrase or an
 * invented sentence is not found. "..." in a quote means "text omitted here";
 * each part must appear in the input, in order.
 *
 * When `window` is given (a chunk of a long text) the search starts inside that
 * window and only falls back to the rest of the text if it is not there, so
 * repeated phrases are attributed to the chunk that reported them.
 */
export function locateEvidenceInIndex(
  index: SearchIndex,
  evidence: string,
  window?: { start: number; end: number },
): EvidenceLookup {
  const segments = splitEvidence(evidence);
  if (segments.length === 0) return { found: false, reason: "evidence_too_short" };
  const regexes = segments.map(segmentToRegExp);

  let matches: RawMatch[] | null = null;
  if (window) {
    const lo = firstIndexAtOrAfter(index.starts, window.start);
    const hi = lastIndexAtOrBefore(index.ends, window.end);
    matches = matchSegments(index, regexes, lo, hi);
  }
  matches ??= matchSegments(index, regexes, 0, index.text.length);
  if (!matches) return { found: false, reason: "evidence_not_found" };

  const first = matches[0] as RawMatch;
  const last = matches[matches.length - 1] as RawMatch;
  const originalSlice = (match: RawMatch): string =>
    index.original
      .slice(index.starts[match.from] as number, index.ends[match.to - 1] as number)
      .replace(/\s+/gu, " ");

  return {
    found: true,
    text: matches.map(originalSlice).join(" \u2026 "),
    position: {
      start: index.starts[first.from] as number,
      end: index.ends[last.to - 1] as number,
    },
  };
}

/** Convenience wrapper that builds the index itself. */
export function locateEvidence(input: string, evidence: string): EvidenceLookup {
  return locateEvidenceInIndex(buildSearchIndex(input), evidence);
}

function sanitizeExplanation(value: string): string {
  return value
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_EXPLANATION_LENGTH);
}

export interface ValidateOptions {
  /** Reuse an index built once for a long text. */
  index?: SearchIndex;
  /** Part of the original text the AI was shown (a chunk). */
  window?: { start: number; end: number };
  /** Drop positions (use for image text, where offsets refer to a transcription). */
  omitPositions?: boolean;
}

/**
 * Checks each AI finding against the original text. Only findings whose
 * evidence really exists in the text and fits the category are returned.
 * Everything else is reported in `rejected` and must not influence the
 * Risk Percentage.
 */
export function validateFindings(
  input: string,
  rawFindings: readonly unknown[],
  options: ValidateOptions = {},
): ValidationOutcome {
  const index = options.index ?? buildSearchIndex(input);
  const valid: IndicatorFinding[] = [];
  const rejected: RejectedFinding[] = [];
  const seen = new Set<string>();

  for (const raw of rawFindings) {
    const parsed = GeminiFindingLenientSchema.safeParse(raw);
    if (!parsed.success) {
      rejected.push({ category: "unknown", reason: "invalid_structure" });
      continue;
    }

    const { category, evidence, explanation, confidence } = parsed.data;
    const lookup = locateEvidenceInIndex(index, evidence, options.window);
    if (!lookup.found) {
      rejected.push({ category, reason: lookup.reason });
      continue;
    }

    const gate = RELEVANCE_PATTERNS[category];
    if (gate && !gate.test(lookup.text)) {
      rejected.push({ category, reason: "evidence_not_relevant" });
      continue;
    }

    const key = `${category}::${lookup.text.toLowerCase()}`;
    if (seen.has(key)) {
      rejected.push({ category, reason: "duplicate" });
      continue;
    }
    seen.add(key);

    const cleaned = sanitizeExplanation(explanation);
    valid.push({
      category,
      source: "gemini",
      evidence: lookup.text,
      explanation: cleaned.length > 0 ? cleaned : INDICATOR_DEFINITIONS[category].description,
      confidence,
      position: options.omitPositions ? null : lookup.position,
    });
  }

  return { valid, rejected };
}

const CONFIDENCE_RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

function overlapRatio(a: EvidencePosition, b: EvidencePosition): number {
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  if (overlap <= 0) return 0;
  return overlap / Math.min(a.end - a.start, b.end - b.start);
}

function isSameEvidence(a: IndicatorFinding, b: IndicatorFinding): boolean {
  if (a.category !== b.category) return false;
  if (a.evidence !== null && b.evidence !== null && a.evidence.toLowerCase() === b.evidence.toLowerCase()) {
    return true;
  }
  return !!a.position && !!b.position && overlapRatio(a.position, b.position) >= 0.5;
}

/**
 * Merges findings coming from several chunks. Two findings are the same when
 * they have the same category and the same evidence text, or their evidence
 * overlaps in the original text by at least half (typical for the overlap
 * zone between chunks). The one with higher confidence, then longer evidence,
 * is kept.
 */
export function dedupeFindings(findings: readonly IndicatorFinding[]): {
  kept: IndicatorFinding[];
  duplicates: number;
} {
  const kept: IndicatorFinding[] = [];
  let duplicates = 0;

  for (const finding of findings) {
    const existingIndex = kept.findIndex((candidate) => isSameEvidence(candidate, finding));
    if (existingIndex === -1) {
      kept.push(finding);
      continue;
    }
    duplicates += 1;
    const existing = kept[existingIndex] as IndicatorFinding;
    const rank = (item: IndicatorFinding): number => CONFIDENCE_RANK[item.confidence ?? "medium"];
    const better =
      rank(finding) > rank(existing) ||
      (rank(finding) === rank(existing) && (finding.evidence?.length ?? 0) > (existing.evidence?.length ?? 0));
    if (better) kept[existingIndex] = finding;
  }

  return { kept, duplicates };
}
