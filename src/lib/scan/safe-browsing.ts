import { z } from "zod";
import { logServerError } from "./logging.ts";
import type { IndicatorFinding } from "./types.ts";

const ENDPOINT = "https://safebrowsing.googleapis.com/v4/threatMatches:find";
const DEFAULT_TIMEOUT_MS = 5000;

const THREAT_LABELS: Record<string, string> = {
  SOCIAL_ENGINEERING: "phishing / social engineering",
  MALWARE: "malware",
  UNWANTED_SOFTWARE: "unwanted software",
  POTENTIALLY_HARMFUL_APPLICATION: "a potentially harmful application",
};

const ResponseSchema = z.object({
  matches: z
    .array(
      z.object({
        threatType: z.string(),
        threat: z.object({ url: z.string() }),
      }),
    )
    .optional(),
});

export type UrlReputationStatus = "clear" | "flagged" | "unavailable";

export interface UrlReputation {
  status: UrlReputationStatus;
  /** Threat types per submitted URL (only URLs that matched). */
  threats: Map<string, string[]>;
}

export type UrlReputationChecker = (urls: readonly string[]) => Promise<UrlReputation>;

export interface SafeBrowsingOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Reads Google's error body (never contains the key) so failures can be diagnosed from the logs. */
async function describeFailure(response: Response): Promise<string> {
  let detail = "";
  try {
    const body: unknown = await response.json();
    const error = (body as { error?: { status?: string; message?: string } }).error;
    detail = [error?.status, error?.message].filter(Boolean).join(": ").replace(/\s+/g, " ").slice(0, 300);
  } catch {
    // Body was not JSON; the status code alone will have to do.
  }
  const hint =
    response.status === 401 || response.status === 403
      ? " Check GOOGLE_SAFE_BROWSING_API_KEY: it must be a Google Cloud API key with the Safe Browsing API enabled and no restriction that blocks it."
      : "";
  return `status ${response.status}${detail ? ` - ${detail}` : ""}.${hint}`;
}

const UNAVAILABLE: UrlReputation = { status: "unavailable", threats: new Map() };

function normalizeForCompare(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/**
 * Creates a checker backed by the Google Safe Browsing Lookup API (v4).
 * The key stays on the server and is passed in by the central runtime config.
 * Only the URLs themselves are sent to Google; this code never opens them. Failures never throw: they return
 * "unavailable" so the scan can continue with the remaining signals.
 */
export function createSafeBrowsingChecker(options: SafeBrowsingOptions = {}): UrlReputationChecker {
  return async (urls) => {
    const apiKey = options.apiKey;
    if (!apiKey || urls.length === 0) return UNAVAILABLE;

    const fetchImpl = options.fetchImpl ?? fetch;
    try {
      const response = await fetchImpl(`${ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        body: JSON.stringify({
          client: { clientId: "scan-anti-scam", clientVersion: "1.0.0" },
          threatInfo: {
            threatTypes: ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION"],
            platformTypes: ["ANY_PLATFORM"],
            threatEntryTypes: ["URL"],
            threatEntries: urls.map((url) => ({ url })),
          },
        }),
      });

      if (!response.ok) {
        logServerError("safe-browsing", `request failed: ${await describeFailure(response)}`, [apiKey]);
        return UNAVAILABLE;
      }

      const parsed = ResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        logServerError("safe-browsing", "unexpected response shape", [apiKey]);
        return UNAVAILABLE;
      }

      const submitted = new Map(urls.map((url) => [normalizeForCompare(url), url]));
      const threats = new Map<string, string[]>();
      for (const match of parsed.data.matches ?? []) {
        const original =
          submitted.get(normalizeForCompare(match.threat.url)) ?? (urls.length === 1 ? urls[0] : undefined);
        if (original === undefined) continue;
        threats.set(original, [...(threats.get(original) ?? []), match.threatType]);
      }

      return { status: threats.size > 0 ? "flagged" : "clear", threats };
    } catch (error) {
      logServerError("safe-browsing", `request error: ${error instanceof Error ? error.name : "unknown"}`, [apiKey]);
      return UNAVAILABLE;
    }
  };
}

/** Turns reputation matches into scoring findings (evidence = the matched URL). */
export function reputationToFindings(
  reputation: UrlReputation,
  displayUrlFor: (submittedUrl: string) => string,
): IndicatorFinding[] {
  const findings: IndicatorFinding[] = [];
  for (const [url, types] of reputation.threats) {
    const labels = [...new Set(types.map((type) => THREAT_LABELS[type] ?? type.toLowerCase()))];
    findings.push({
      category: "safe_browsing_match",
      source: "safe_browsing",
      evidence: displayUrlFor(url),
      explanation: `Google Safe Browsing lists this URL for ${labels.join(", ")}. Browsers such as Chrome warn users before opening it.`,
    });
  }
  return findings;
}
