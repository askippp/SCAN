import { extractUrls } from "./input-classifier.ts";
import type { UrlReputation } from "./safe-browsing.ts";
import type { IndicatorFinding } from "./types.ts";
import { isOfficialBrandHost, parseUserUrl } from "./url-analyzer.ts";

export interface ResolvedConflict {
  finding: IndicatorFinding;
  reason: string;
}

export interface ConflictResolution {
  kept: IndicatorFinding[];
  conflicts: ResolvedConflict[];
}

function hostsOf(evidence: string): string[] | null {
  const urls = extractUrls(evidence);
  if (urls.length === 0) return null;
  const hosts: string[] = [];
  for (const url of urls) {
    try {
      hosts.push(parseUserUrl(url).hostname);
    } catch {
      return null;
    }
  }
  return hosts;
}

/**
 * Resolves contradictions between the AI and deterministic checks, so the
 * Risk Percentage is not inflated by a claim the facts contradict.
 *
 * Rule: if the AI calls a link suspicious but EVERY link in its evidence points
 * to a known official brand domain, and Safe Browsing does not list it, the
 * AI claim is set aside (and reported to the user as a notice). A Safe Browsing
 * threat always wins and is never set aside.
 */
export function resolveConflicts(
  findings: readonly IndicatorFinding[],
  reputation: UrlReputation,
): ConflictResolution {
  const kept: IndicatorFinding[] = [];
  const conflicts: ResolvedConflict[] = [];

  for (const finding of findings) {
    if (finding.category === "suspicious_link" && finding.source === "gemini" && finding.evidence) {
      const hosts = hostsOf(finding.evidence);
      const anyThreat = reputation.threats.size > 0;
      if (hosts && !anyThreat && hosts.every(isOfficialBrandHost)) {
        conflicts.push({
          finding,
          reason: `The AI flagged a link as suspicious, but it points to a known official domain (${[...new Set(hosts)].join(", ")}), so this indicator was not counted.`,
        });
        continue;
      }
    }
    kept.push(finding);
  }

  return { kept, conflicts };
}
