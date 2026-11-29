export type InputType = "url" | "text";

export interface ClassifiedInput {
  type: InputType;
  value: string;
}


const EXPLICIT_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//iu;
const NON_HTTP_SCHEME = /^(?:javascript|data|vbscript|file|ftp|mailto|tel|sms):/iu;
const BARE_DOMAIN =
  /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}]{2,}(?::\d{2,5})?(?:[/?#]\S*)?$/iu;
const BARE_IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}(?::\d{2,5})?(?:[/?#]\S*)?$/u;

/** Decides whether the input is a single URL or free text. */
export function classifyInput(raw: string): ClassifiedInput {
  const value = raw.trim();
  if (/\s/u.test(value)) return { type: "text", value };

  if (EXPLICIT_SCHEME.test(value) || NON_HTTP_SCHEME.test(value)) return { type: "url", value };
  if (BARE_DOMAIN.test(value) || BARE_IPV4.test(value)) return { type: "url", value };

  return { type: "text", value };
}

const URL_IN_TEXT =
  /(?:https?:\/\/|www\.)[^\s<>"'\u201C\u201D]+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"'\u201C\u201D]*)/giu;
const BARE_DOMAIN_IN_TEXT =
  /\b(?:[a-z0-9-]+\.)+(?:com|net|org|info|biz|io|co|id|xyz|top|click|link|site|online|shop|store|app|me|ly|gl|tk|ml|ga|cf|gq|icu|cyou|buzz|work|zip|live|vip|cc|ws)\b/giu;

function stripTrailingPunctuation(value: string): string {
  return value.replace(/[.,;:!?)\]}'"\u201D\u2019]+$/u, "");
}

/** Finds links inside free text (de-duplicated, in order, at most `max`). */
export function extractUrls(text: string, max = 10): string[] {
  const found: Array<{ index: number; url: string }> = [];

  for (const pattern of [URL_IN_TEXT, BARE_DOMAIN_IN_TEXT]) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const url = stripTrailingPunctuation(match[0]);
      if (url.length > 3) found.push({ index: match.index ?? 0, url });
    }
  }

  const seen = new Set<string>();
  const ordered: string[] = [];
  const candidates = found.sort((a, b) => a.index - b.index);

  for (const { url } of candidates) {
    const key = url.toLowerCase();
    // Skip a bare domain that is just the start of a longer link already found.
    const coveredByLonger = ordered.some((existing) => existing.toLowerCase().includes(key));
    if (seen.has(key) || coveredByLonger) continue;
    seen.add(key);
    ordered.push(url);
    if (ordered.length >= max) break;
  }

  return ordered;
}
