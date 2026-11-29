import { RISK_LEVEL_LABELS } from "@/constants/risk";
import type { ScanResult } from "@/lib/scan/schemas";

/** Plain-text summary for sharing. It never includes the user's original content. */
export function buildShareText(result: ScanResult): string {
  const headline =
    result.riskPercentage !== null && result.riskLevel !== null
      ? `SCAN result: Risk Percentage ${result.riskPercentage}% - ${RISK_LEVEL_LABELS[result.riskLevel]}`
      : "SCAN result: not enough evidence to calculate a Risk Percentage";

  const lines = [headline, `Classification: ${result.classification}`];

  const flags = result.indicators.filter((indicator) => indicator.contribution > 0);
  if (flags.length > 0) {
    lines.push("", "Red flags:", ...flags.map((indicator) => `- ${indicator.label}`));
  }

  lines.push("", result.meta.disclaimer);
  return lines.join("\n");
}
