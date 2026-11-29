import type { IndicatorGroup } from "./indicators.ts";

export interface ScoringConfig {
  /** Bump when weights or rules change so results stay comparable. */
  version: string;
  /** Minimum score for each level. Anything below `medium` is "low". */
  thresholds: { medium: number; high: number };
  /** Maximum points a single group of related indicators can contribute. */
  groupCaps: Record<IndicatorGroup, number>;
  /** Weight multiplier for the 2nd, 3rd... indicator inside the same group. */
  secondaryWeightFactor: number;
  /** Minimum indicator weight to be shown as high / medium severity. */
  severityTiers: { high: number; medium: number };
  /**
   * Multiplier applied to an AI indicator according to how sure the AI was.
   * Deterministic indicators (URL checks) always count with factor 1.
   */
  confidenceFactors: { high: number; medium: number; low: number };
}

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  version: "1.1.0",
  thresholds: { medium: 35, high: 70 },
  groupCaps: {
    data_request: 40,
    impersonation: 30,
    pressure: 25,
    link: 80,
    other: 10,
  },
  secondaryWeightFactor: 0.5,
  severityTiers: { high: 25, medium: 12 },
  confidenceFactors: { high: 1, medium: 0.85, low: 0.5 },
};

export const PERCENTAGE_DISCLAIMER =
  "This Risk Percentage is an indicator-based estimate, not a calibrated probability that the content is phishing.";

function readThreshold(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export function assertValidScoringConfig(config: ScoringConfig): void {
  const { medium, high } = config.thresholds;
  if (!(medium > 0 && medium < high && high <= 100)) {
    throw new Error("Invalid scoring thresholds: expected 0 < medium < high <= 100.");
  }
  const factors = config.confidenceFactors;
  const values = [factors.high, factors.medium, factors.low];
  if (!values.every((factor) => factor > 0 && factor <= 1) || !(factors.low <= factors.medium && factors.medium <= factors.high)) {
    throw new Error("Invalid confidence factors: expected 0 < low <= medium <= high <= 1.");
  }
}

/** Default config, optionally overridden by RISK_THRESHOLD_MEDIUM / RISK_THRESHOLD_HIGH. */
export function getScoringConfig(env: Record<string, string | undefined> = process.env): ScoringConfig {
  const config: ScoringConfig = {
    ...DEFAULT_SCORING_CONFIG,
    thresholds: {
      medium: readThreshold(env.RISK_THRESHOLD_MEDIUM, DEFAULT_SCORING_CONFIG.thresholds.medium),
      high: readThreshold(env.RISK_THRESHOLD_HIGH, DEFAULT_SCORING_CONFIG.thresholds.high),
    },
  };

  try {
    assertValidScoringConfig(config);
    return config;
  } catch {
    // Misconfigured env must not take the endpoint down: fall back to defaults.
    return DEFAULT_SCORING_CONFIG;
  }
}
