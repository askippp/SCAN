import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_SCORING_CONFIG, getScoringConfig } from "../../src/lib/scan/config.ts";
import { INDICATOR_DEFINITIONS } from "../../src/lib/scan/indicators.ts";
import { resolveConflicts } from "../../src/lib/scan/conflict-resolver.ts";
import { assessUncertainty } from "../../src/lib/scan/report-builder.ts";
import { calculateRiskPercentage, levelForPercentage } from "../../src/lib/scan/risk-scoring.ts";
import type { Confidence, IndicatorCategory } from "../../src/lib/scan/schemas.ts";
import type { IndicatorFinding } from "../../src/lib/scan/types.ts";
import { clear } from "./helpers.ts";

const make = (
  category: IndicatorCategory,
  source: IndicatorFinding["source"] = "gemini",
  confidence: Confidence | null = null,
): IndicatorFinding => ({ category, source, evidence: "x", explanation: "x", confidence });

describe("existing weights and thresholds are unchanged (regression guard)", () => {
  it("keeps the original thresholds and category weights", () => {
    assert.deepEqual(DEFAULT_SCORING_CONFIG.thresholds, { medium: 35, high: 70 });
    const original: Partial<Record<IndicatorCategory, number>> = {
      credential_request: 35, sensitive_info_request: 25, impersonation: 20, lookalike_domain: 25,
      urgency: 12, threat_consequence: 15, psychological_manipulation: 10, suspicious_link: 15,
      safe_browsing_match: 75, ip_address_host: 20, punycode_domain: 20, credentials_in_url: 20,
      excessive_subdomains: 10, suspicious_tld: 10, url_shortener: 10, sensitive_keywords_in_url: 8,
      insecure_protocol: 5, other_social_engineering: 8,
    };
    for (const [category, weight] of Object.entries(original)) {
      assert.equal(INDICATOR_DEFINITIONS[category as IndicatorCategory].weight, weight, category);
    }
  });
});

describe("calculateRiskPercentage", () => {
  it("is 0 / low with no indicators", () => {
    const result = calculateRiskPercentage([]);
    assert.equal(result.percentage, 0);
    assert.equal(result.level, "low");
    assert.equal(result.severityBreakdown.high.share, 0);
  });

  it("gives a low-impact single indicator a small, low percentage", () => {
    const result = calculateRiskPercentage([make("insecure_protocol", "url_heuristic")]);
    assert.equal(result.percentage, 5);
    assert.equal(result.level, "low");
  });

  it("is deterministic and always an integer between 0 and 100", () => {
    const input = [make("credential_request"), make("urgency"), make("lookalike_domain", "url_heuristic")];
    assert.deepEqual(calculateRiskPercentage(input), calculateRiskPercentage(input));
    const { percentage } = calculateRiskPercentage(input);
    assert.ok(Number.isInteger(percentage) && percentage >= 0 && percentage <= 100);
  });

  it("adds independent indicators from different groups", () => {
    const result = calculateRiskPercentage([make("credential_request"), make("impersonation"), make("suspicious_link")]);
    assert.equal(result.percentage, 35 + 20 + 15);
  });

  it("counts a category once however many times it is reported", () => {
    const once = calculateRiskPercentage([make("urgency")]);
    const thrice = calculateRiskPercentage([make("urgency"), make("urgency"), make("urgency")]);
    assert.equal(once.percentage, thrice.percentage);
    assert.equal(thrice.indicators.filter((item) => item.contribution > 0).length, 1);
  });

  it("does not double count related pressure indicators", () => {
    const pressure = calculateRiskPercentage([make("urgency"), make("threat_consequence"), make("psychological_manipulation")]);
    assert.equal(pressure.percentage, 25); // 15 + 0.5 * (12 + 10) = 26, capped at 25
    assert.ok(pressure.percentage < 12 + 15 + 10);
  });

  it("scores a typical bank-phishing message as high", () => {
    const result = calculateRiskPercentage([make("impersonation"), make("credential_request"), make("urgency"), make("threat_consequence"), make("suspicious_link")]);
    assert.equal(result.level, "high");
  });

  it("treats a confirmed Safe Browsing threat as high on its own", () => {
    assert.equal(calculateRiskPercentage([make("safe_browsing_match", "safe_browsing")]).level, "high");
  });

  it("never exceeds 100", () => {
    const everything = (Object.keys(INDICATOR_DEFINITIONS) as IndicatorCategory[]).map((category) => make(category));
    assert.equal(calculateRiskPercentage(everything).percentage <= 100, true);
  });

  it("splits contribution across severity tiers that add up to 1", () => {
    const { severityBreakdown } = calculateRiskPercentage([make("credential_request"), make("urgency"), make("insecure_protocol")]);
    const total = severityBreakdown.high.share + severityBreakdown.medium.share + severityBreakdown.low.share;
    assert.ok(Math.abs(total - 1) < 1e-9);
    assert.deepEqual([severityBreakdown.high.count, severityBreakdown.medium.count, severityBreakdown.low.count], [1, 1, 1]);
  });
});

describe("level boundaries", () => {
  it("applies >= at each default threshold", () => {
    assert.equal(levelForPercentage(34, DEFAULT_SCORING_CONFIG), "low");
    assert.equal(levelForPercentage(35, DEFAULT_SCORING_CONFIG), "medium");
    assert.equal(levelForPercentage(69, DEFAULT_SCORING_CONFIG), "medium");
    assert.equal(levelForPercentage(70, DEFAULT_SCORING_CONFIG), "high");
    assert.equal(levelForPercentage(100, DEFAULT_SCORING_CONFIG), "high");
    assert.equal(levelForPercentage(0, DEFAULT_SCORING_CONFIG), "low");
  });

  it("hits the exact boundary produced by real findings", () => {
    const findings = [make("credential_request")]; // exactly 35
    assert.equal(calculateRiskPercentage(findings).percentage, 35);
    assert.equal(calculateRiskPercentage(findings).level, "medium");
    const justAbove = { ...DEFAULT_SCORING_CONFIG, thresholds: { medium: 36, high: 70 } };
    assert.equal(calculateRiskPercentage(findings, justAbove).level, "low");
    const strict = { ...DEFAULT_SCORING_CONFIG, thresholds: { medium: 10, high: 35 } };
    assert.equal(calculateRiskPercentage(findings, strict).level, "high");
  });

  it("rejects invalid thresholds and confidence factors, and falls back from bad env values", () => {
    assert.throws(() => calculateRiskPercentage([], { ...DEFAULT_SCORING_CONFIG, thresholds: { medium: 80, high: 40 } }));
    assert.throws(() => calculateRiskPercentage([], { ...DEFAULT_SCORING_CONFIG, confidenceFactors: { high: 1, medium: 1.5, low: 0.5 } }));
    assert.deepEqual(getScoringConfig({ RISK_THRESHOLD_MEDIUM: "20", RISK_THRESHOLD_HIGH: "50" }).thresholds, { medium: 20, high: 50 });
    assert.deepEqual(getScoringConfig({ RISK_THRESHOLD_MEDIUM: "90", RISK_THRESHOLD_HIGH: "10" }).thresholds, DEFAULT_SCORING_CONFIG.thresholds);
  });
});

describe("evidence quality (confidence)", () => {
  it("weakens uncertain AI findings but never touches deterministic ones", () => {
    const high = calculateRiskPercentage([make("credential_request", "gemini", "high")]);
    const medium = calculateRiskPercentage([make("credential_request", "gemini", "medium")]);
    const low = calculateRiskPercentage([make("credential_request", "gemini", "low")]);
    assert.deepEqual([high.percentage, medium.percentage, low.percentage], [35, 30, 18]);
    assert.equal(low.indicators[0]?.quality, "uncertain");
    assert.equal(high.indicators[0]?.quality, "confirmed");
    assert.equal(calculateRiskPercentage([make("safe_browsing_match", "safe_browsing")]).percentage, 75);
  });

  it("lets a strong finding lead its group and a weak one add little", () => {
    const result = calculateRiskPercentage([make("urgency", "gemini", "low"), make("threat_consequence", "gemini", "high")]);
    assert.equal(result.percentage, Math.round(15 + 0.5 * 12 * 0.5));
  });
});

describe("conflicting indicators", () => {
  const link = (evidence: string): IndicatorFinding => ({ ...make("suspicious_link"), evidence });

  it("sets aside an AI 'suspicious link' that points only to official domains", () => {
    const { kept, conflicts } = resolveConflicts([link("klik https://www.klikbca.com/login")], clear);
    assert.equal(kept.length, 0);
    assert.match(conflicts[0]?.reason ?? "", /official domain/);
  });

  it("keeps it when any link is not official, or when Safe Browsing lists a threat", () => {
    assert.equal(resolveConflicts([link("https://www.klikbca.com dan http://bca-klik.xyz")], clear).kept.length, 1);
    assert.equal(resolveConflicts([link("https://evil.example.com")], clear).kept.length, 1);
    const flagged = { status: "flagged" as const, threats: new Map([["https://www.klikbca.com/", ["SOCIAL_ENGINEERING"]]]) };
    assert.equal(resolveConflicts([link("https://www.klikbca.com")], flagged).kept.length, 1);
  });

  it("never sets aside findings that are not AI link claims", () => {
    const urgency = make("urgency");
    assert.equal(resolveConflicts([urgency], clear).kept.length, 1);
  });
});

describe("assessUncertainty", () => {
  const base = { safeBrowsingUnavailable: false, failedChunks: 0, rejectedEvidence: 0, validFindings: 0, onlyLowConfidence: false, imagePartiallyReadable: false };
  it("maps gaps to a level", () => {
    assert.equal(assessUncertainty(base), "low");
    assert.equal(assessUncertainty({ ...base, safeBrowsingUnavailable: true }), "medium");
    assert.equal(assessUncertainty({ ...base, failedChunks: 1 }), "high");
    assert.equal(assessUncertainty({ ...base, rejectedEvidence: 2, validFindings: 1, imagePartiallyReadable: true }), "high");
    assert.equal(assessUncertainty({ ...base, rejectedEvidence: 1, validFindings: 3 }), "low");
  });
});
