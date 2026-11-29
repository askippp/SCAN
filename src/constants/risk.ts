import type { RiskLevel } from "@/lib/scan/schemas";

export const RISK_LEVEL_LABELS: Record<RiskLevel, string> = {
  low: "Low Risk",
  medium: "Medium Risk",
  high: "High Risk",
};

/** Display order for the severity bars (most severe first). */
export const SEVERITY_ORDER: readonly RiskLevel[] = ["high", "medium", "low"];

/** How the Google Safe Browsing outcome is described to users. */
export const SAFE_BROWSING_LABELS = {
  flagged: "Confirmed threat",
  clear: "No known threat detected",
  unavailable: "Unable to verify",
} as const;
