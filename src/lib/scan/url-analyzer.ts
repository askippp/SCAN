import { BRAND_PROFILES, type BrandProfile } from "./brands.ts";
import { ScanError } from "./errors.ts";
import type { IndicatorCategory } from "./schemas.ts";
import type { IndicatorFinding } from "./types.ts";

export interface ParsedUrl {
  /** Normalised absolute URL, used for the reputation lookup. */
  href: string;
  hostname: string;
  registrableDomain: string;
  tld: string;
  subdomainCount: number;
  isIpAddress: boolean;
  /** Protocol the user actually typed, or null when none was given. */
  explicitProtocol: "http:" | "https:" | null;
  username: string;
  pathname: string;
  /** The URL exactly as the user wrote it (trimmed). */
  raw: string;
  /** Explicit non-default port, or "". */
  port: string;
  /** Decoded query parameters as [name, value] pairs. */
  queryParams: Array<[string, string]>;
}

const MAX_URL_LENGTH = 2048;

/** Second-level public suffixes so "bca.co.id" is treated as one registrable domain. */
const SECOND_LEVEL_SUFFIXES = new Set([
  "co.id", "go.id", "ac.id", "or.id", "web.id", "sch.id", "my.id", "biz.id", "net.id", "mil.id", "desa.id",
  "co.uk", "org.uk", "gov.uk", "ac.uk", "com.au", "net.au", "org.au", "co.nz", "co.jp", "co.in",
  "com.sg", "com.my", "com.br", "com.cn", "com.hk", "co.za", "com.tr", "com.mx",
]);

const SUSPICIOUS_TLDS = new Set([
  "xyz", "top", "click", "link", "icu", "cyou", "buzz", "rest", "gq", "tk", "ml", "ga", "cf",
  "zip", "mov", "loan", "work", "monster", "cfd", "sbs",
]);

const URL_SHORTENERS = new Set([
  "bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd", "cutt.ly", "s.id", "rebrand.ly",
  "shorturl.at", "ow.ly", "bit.do", "t.ly", "rb.gy", "v.gd", "tiny.cc", "buff.ly", "lnkd.in",
]);

const SENSITIVE_KEYWORDS =
  /(?:^|[^a-z])(login|signin|sign-in|verify|verification|secure|update|confirm|password|otp|wallet|banking|akun|verifikasi|konfirmasi|klaim|hadiah|undian)(?:[^a-z]|$)/iu;

function invalidUrl(message: string): ScanError {
  return new ScanError("INVALID_URL", message, 400);
}

function registrableDomainOf(hostname: string): { domain: string; subdomainCount: number } {
  const labels = hostname.split(".");
  const lastTwo = labels.slice(-2).join(".");
  const keep = SECOND_LEVEL_SUFFIXES.has(lastTwo) ? 3 : 2;
  const domainLabels = labels.slice(-keep);
  return {
    domain: domainLabels.join("."),
    subdomainCount: Math.max(0, labels.length - domainLabels.length),
  };
}

/** Parses and normalises a user-supplied URL. Never fetches it. */
export function parseUserUrl(raw: string): ParsedUrl {
  const trimmed = raw.trim();
  if (trimmed.length > MAX_URL_LENGTH) throw invalidUrl("The URL is too long.");
  // The URL parser silently deletes tabs/newlines, which can disguise a link. Refuse instead.
  if (/[\u0000-\u0020\u007F-\u009F]/u.test(trimmed)) {
    throw invalidUrl("The URL contains spaces or control characters.");
  }

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed);
  const looksLikeHostWithPort = /^[^/?#]*:\d+(?:[/?#]|$)/u.test(trimmed);
  if (!hasScheme && !looksLikeHostWithPort && /^[a-z][a-z0-9+.-]*:/iu.test(trimmed)) {
    throw invalidUrl("Only http and https links can be scanned.");
  }

  let url: URL;
  try {
    url = new URL(hasScheme ? trimmed : `https://${trimmed}`);
  } catch {
    throw invalidUrl("That doesn't look like a valid URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw invalidUrl("Only http and https links can be scanned.");
  }

  const hostname = url.hostname.replace(/\.$/u, "").toLowerCase();
  const isIpAddress = /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(hostname) || hostname.startsWith("[");
  if (!hostname || (!isIpAddress && !hostname.includes("."))) {
    throw invalidUrl("The URL must contain a full domain name, for example example.com.");
  }

  const { domain, subdomainCount } = isIpAddress
    ? { domain: hostname, subdomainCount: 0 }
    : registrableDomainOf(hostname);

  return {
    href: url.href,
    hostname,
    registrableDomain: domain,
    tld: hostname.split(".").at(-1) ?? "",
    subdomainCount,
    isIpAddress,
    explicitProtocol: hasScheme ? (url.protocol as "http:" | "https:") : null,
    username: url.username,
    pathname: safeDecode(url.pathname),
    raw: trimmed,
    port: url.port,
    queryParams: [...url.searchParams.entries()],
  };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function levenshteinIsOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
}

const LEET_MAP: Record<string, string> = { "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", $: "s", "@": "a" };

function isTyposquat(token: string, brandTokens: readonly string[]): boolean {
  const deLeeted = [...token].map((char) => LEET_MAP[char] ?? char).join("");
  if (deLeeted !== token && brandTokens.includes(deLeeted)) return true;
  return brandTokens.some(
    (brandToken) => brandToken.length >= 5 && token.length >= 5 && levenshteinIsOne(token, brandToken),
  );
}

function isOnOfficialDomain(hostname: string, brand: BrandProfile): boolean {
  return brand.officialDomains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}

export function isOfficialBrandHost(hostname: string): boolean {
  return BRAND_PROFILES.some((brand) => isOnOfficialDomain(hostname, brand));
}

function findLookalikeBrand(hostname: string): BrandProfile | null {
  const tokens = hostname.split(/[.\-_]/u).filter(Boolean);
  for (const brand of BRAND_PROFILES) {
    if (isOnOfficialDomain(hostname, brand)) continue;
    if (tokens.some((token) => brand.tokens.includes(token) || isTyposquat(token, brand.tokens))) {
      return brand;
    }
  }
  return null;
}

function finding(category: IndicatorCategory, evidence: string, explanation: string): IndicatorFinding {
  return { category, source: "url_heuristic", evidence, explanation };
}

/**
 * Deterministic checks on the shape of a URL. Nothing is fetched and no AI is
 * involved, so every explanation is generated from facts we can verify.
 */
export function analyzeUrlHeuristics(parsed: ParsedUrl): IndicatorFinding[] {
  const findings: IndicatorFinding[] = [];
  const onOfficialDomain = isOfficialBrandHost(parsed.hostname);

  if (parsed.isIpAddress) {
    findings.push(
      finding("ip_address_host", parsed.hostname, `The link points to the IP address ${parsed.hostname} instead of a named website. Legitimate services almost always use a domain name.`),
    );
  }

  if (parsed.hostname.split(".").some((label) => label.startsWith("xn--"))) {
    findings.push(
      finding("punycode_domain", parsed.hostname, `The domain ${parsed.hostname} uses punycode (xn--), which can hide look-alike characters from other alphabets.`),
    );
  }

  if (parsed.username !== "") {
    findings.push(
      finding("credentials_in_url", `${parsed.username}@`, "The URL has a user@ section before the host. Everything before the @ is ignored by the browser, so it can be used to make a link look trustworthy."),
    );
  }

  if (!parsed.isIpAddress && parsed.subdomainCount >= 3) {
    findings.push(
      finding("excessive_subdomains", parsed.hostname, `The host has ${parsed.subdomainCount} subdomain levels in front of ${parsed.registrableDomain}. Long chains are a common trick to push the real domain out of sight.`),
    );
  }

  if (!parsed.isIpAddress && SUSPICIOUS_TLDS.has(parsed.tld)) {
    findings.push(
      finding("suspicious_tld", `.${parsed.tld}`, `The domain ends in .${parsed.tld}, an ending that is frequently abused in scam campaigns. This alone does not prove the site is malicious.`),
    );
  }

  if (URL_SHORTENERS.has(parsed.registrableDomain)) {
    findings.push(
      finding("url_shortener", parsed.registrableDomain, `${parsed.registrableDomain} is a link shortener, so the real destination is hidden until the link is opened.`),
    );
  }

  if (parsed.explicitProtocol === "http:") {
    findings.push(
      finding("insecure_protocol", "http://", "The link uses plain HTTP, so anything you type on the page is sent without encryption."),
    );
  }

  if (!parsed.isIpAddress) {
    const brand = findLookalikeBrand(parsed.hostname);
    if (brand) {
      findings.push(
        finding("lookalike_domain", parsed.hostname, `The domain ${parsed.hostname} resembles ${brand.name} but is not one of its known official domains (${brand.officialDomains.join(", ")}).`),
      );
    }
  }

  if (!onOfficialDomain) {
    const keyword = SENSITIVE_KEYWORDS.exec(`${parsed.hostname}${parsed.pathname}`)?.[1];
    if (keyword) {
      findings.push(
        finding("sensitive_keywords_in_url", keyword, `The URL contains the word "${keyword}". Fake pages often use words like this to look like a real login or verification step.`),
      );
    }
  }

  const encoding = findUnusualEncoding(parsed);
  if (encoding) {
    findings.push(finding("unusual_encoding", encoding.evidence, encoding.explanation));
  }

  const redirect = findRedirectParameter(parsed);
  if (redirect) {
    findings.push(
      finding("redirect_parameter", redirect.evidence, `The URL contains a "${redirect.name}" parameter that sends the visitor on to ${redirect.host}. Scammers use this to hide the real destination behind a trusted-looking address.`),
    );
  }

  if (parsed.port !== "") {
    findings.push(
      finding("nonstandard_port", `:${parsed.port}`, `The link uses port ${parsed.port} instead of the normal web ports. Legitimate sites rarely do this.`),
    );
  }

  return findings;
}

const REDIRECT_PARAM_NAMES = new Set([
  "url", "u", "redirect", "redirect_url", "redirect_uri", "redirecturl", "return", "returnurl", "return_url",
  "next", "continue", "dest", "destination", "goto", "target", "link", "to", "r",
]);

function decodeTwice(value: string): string {
  return safeDecode(safeDecode(value));
}

/** Detects a query parameter whose value is a link to ANOTHER website. Nothing is fetched. */
function findRedirectParameter(parsed: ParsedUrl): { name: string; host: string; evidence: string } | null {
  for (const [name, value] of parsed.queryParams) {
    if (!REDIRECT_PARAM_NAMES.has(name.toLowerCase())) continue;
    const decoded = decodeTwice(value).trim();
    const target = /^(?:https?:)?\/\/([^/?#\s]+)/iu.exec(decoded);
    if (!target) continue;
    const host = (target[1] as string).replace(/^.*@/, "").replace(/:\d+$/, "").toLowerCase();
    if (host === parsed.hostname || host.endsWith(`.${parsed.registrableDomain}`)) continue;
    return { name, host, evidence: `${name}=${decoded}`.slice(0, 120) };
  }
  return null;
}

const ENCODED_UNRESERVED = /%(?:4[1-9A-F]|5[0-9A]|6[1-9A-F]|7[0-9A]|3[0-9]|2[DE]|5F|7E)/giu;

/** Detects encoding tricks that hide where a link really goes. */
function findUnusualEncoding(parsed: ParsedUrl): { evidence: string; explanation: string } | null {
  const authority = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^/?#]*)/iu.exec(parsed.raw)?.[1] ?? "";
  if (authority.includes("%")) {
    return { evidence: authority, explanation: "The website address itself is percent-encoded, which is never needed for a normal domain and can disguise it." };
  }
  if (parsed.raw.includes("\\")) {
    return { evidence: "\\", explanation: "The URL contains backslashes, which some browsers treat as slashes. This can disguise the real destination." };
  }
  const rest = parsed.raw.slice(parsed.raw.indexOf(authority) + authority.length);
  const doubleEncoded = /%25[0-9a-f]{2}/iu.exec(rest);
  if (doubleEncoded) {
    return { evidence: doubleEncoded[0], explanation: "The URL is encoded twice (for example %252e), a technique used to slip past filters." };
  }
  const hidden = /%(?:2f|5c|40|00)/iu.exec(rest.split(/[?#]/)[0] ?? "");
  if (hidden) {
    return { evidence: hidden[0], explanation: "The path contains an encoded slash, backslash, @ or null character, which is commonly used to confuse security checks." };
  }
  const unreserved = rest.match(ENCODED_UNRESERVED) ?? [];
  if (unreserved.length >= 3) {
    return { evidence: unreserved.slice(0, 3).join(""), explanation: "Ordinary letters or digits are written as %XX codes. There is no reason to do this except to hide the text of the link." };
  }
  return null;
}
