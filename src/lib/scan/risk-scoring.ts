import {
  DEFAULT_SCORING_CONFIG,
  assertValidScoringConfig,
  type ScoringConfig,
} from "./config.ts";
import { INDICATOR_DEFINITIONS, type IndicatorGroup } from "./indicators.ts";
import type { IndicatorResult, RiskLevel } from "./schemas.ts";
import type { IndicatorFinding } from "./types.ts";

export interface SeverityTier {
  count: number;
  share: number;
}

export interface RiskAssessment {
  /** The Risk Percentage: an integer from 0 to 100. */
  percentage: number;
  level: RiskLevel;
  indicators: IndicatorResult[];
  severityBreakdown: Record<RiskLevel, SeverityTier>;
  groupPercentages: Partial<Record<IndicatorGroup, number>>;
}

interface WeightedFinding {
  finding: IndicatorFinding;
  /** Catalog weight (fixed, never chosen by the AI). */
  weight: number;
  /** Weight after the confidence factor; this is what is summed. */
  effectiveWeight: number;
  group: IndicatorGroup;
  counted: boolean;
}

export function levelForPercentage(percentage: number, config: ScoringConfig): RiskLevel {
  if (percentage >= config.thresholds.high) return "high";
  if (percentage >= config.thresholds.medium) return "medium";
  return "low";
}

function severityForWeight(weight: number, config: ScoringConfig): RiskLevel {
  if (weight >= config.severityTiers.high) return "high";
  if (weight >= config.severityTiers.medium) return "medium";
  return "low";
}

/**
 * Computes the Risk Percentage from indicators that have already been verified.
 * Documented in docs/RISK_PERCENTAGE.md.
 *
 * 1. Every category has a fixed weight (see indicators.ts). The AI never picks one.
 * 2. An AI indicator is multiplied by a confidence factor (high 1.0, medium 0.85,
 *    low 0.5) so weak observations count for less. Deterministic indicators
 *    (URL checks, Safe Browsing) always count in full.
 * 3. A category counts once, however many times it was reported.
 * 4. Related categories share a group. Inside a group the strongest indicator
 *    counts fully, the others are multiplied by `secondaryWeightFactor`, and the
 *    group total is capped. This avoids double counting overlapping signals.
 * 5. The sum is rounded and clamped to 0..100, then mapped to a level using the
 *    thresholds.
 */
export function calculateRiskPercentage(
  findings: readonly IndicatorFinding[],
  config: ScoringConfig = DEFAULT_SCORING_CONFIG,
): RiskAssessment {
  assertValidScoringConfig(config);

  const seenCategories = new Set<string>();
  const weighted: WeightedFinding[] = findings.map((finding) => {
    const definition = INDICATOR_DEFINITIONS[finding.category];
    const counted = !seenCategories.has(finding.category);
    seenCategories.add(finding.category);
    const factor = finding.confidence ? config.confidenceFactors[finding.confidence] : 1;
    return {
      finding,
      weight: definition.weight,
      effectiveWeight: definition.weight * factor,
      group: definition.group,
      counted,
    };
  });

  const contributions = new Map<WeightedFinding, number>();
  const groupPercentages: Partial<Record<IndicatorGroup, number>> = {};
  const groups = new Set(weighted.filter((item) => item.counted).map((item) => item.group));

  for (const group of groups) {
    const members = weighted
      .filter((item) => item.counted && item.group === group)
      .sort((a, b) => b.effectiveWeight - a.effectiveWeight);

    const base = (item: WeightedFinding, index: number): number =>
      index === 0 ? item.effectiveWeight : item.effectiveWeight * config.secondaryWeightFactor;

    const raw = members.reduce((sum, item, index) => sum + base(item, index), 0);
    const cap = config.groupCaps[group];
    const scale = raw > cap ? cap / raw : 1;

    members.forEach((item, index) => contributions.set(item, base(item, index) * scale));
    groupPercentages[group] = Math.min(raw, cap);
  }

  const total = [...contributions.values()].reduce((sum, value) => sum + value, 0);
  const percentage = Math.max(0, Math.min(100, Math.round(total)));

  const tierPoints: Record<RiskLevel, number> = { low: 0, medium: 0, high: 0 };
  const tierCounts: Record<RiskLevel, number> = { low: 0, medium: 0, high: 0 };

  const indicators: IndicatorResult[] = weighted.map((item) => {
    const contribution = contributions.get(item) ?? 0;
    if (item.counted) {
      const tier = severityForWeight(item.weight, config);
      tierPoints[tier] += contribution;
      tierCounts[tier] += 1;
    }
    return {
      category: item.finding.category,
      label: INDICATOR_DEFINITIONS[item.finding.category].label,
      explanation: item.finding.explanation,
      evidence: item.finding.evidence,
      source: item.finding.source,
      weight: item.weight,
      contribution: Math.round(contribution * 10) / 10,
      confidence: item.finding.confidence ?? null,
      quality: item.finding.confidence === "low" ? "uncertain" : "confirmed",
      position: item.finding.position ?? null,
    };
  });

  const share = (tier: RiskLevel): number => (total > 0 ? tierPoints[tier] / total : 0);

  return {
    percentage,
    level: levelForPercentage(percentage, config),
    indicators,
    severityBreakdown: {
      high: { count: tierCounts.high, share: share("high") },
      medium: { count: tierCounts.medium, share: share("medium") },
      low: { count: tierCounts.low, share: share("low") },
    },
    groupPercentages,
  };
}
