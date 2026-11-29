import { PERCENTAGE_DISCLAIMER, type ScoringConfig } from "./config.ts";
import type { RiskAssessment } from "./risk-scoring.ts";
import type {
  AnalysisStatus,
  GeminiStatus,
  ImageReadability,
  InputType,
  SafeBrowsingStatus,
  ScamType,
  ScanResult,
  UncertaintyLevel,
} from "./schemas.ts";

const SCAM_TYPE_LABELS: Record<Exclude<ScamType, "none">, string> = {
  bank_impersonation: "Phishing/Bank Impersonation",
  government_impersonation: "Phishing/Government Impersonation",
  delivery_scam: "Phishing/Delivery Scam",
  prize_scam: "Phishing/Prize Scam",
  investment_scam: "Phishing/Investment Scam",
  account_takeover: "Phishing/Account Takeover",
  job_scam: "Phishing/Job Scam",
  tech_support_scam: "Phishing/Tech Support Scam",
  personal_relationship_scam: "Phishing/Personal Relationship Scam",
  other_phishing: "Phishing/Other",
};

export interface UncertaintySignals {
  /** Reputation of at least one link could not be checked. */
  safeBrowsingUnavailable: boolean;
  failedChunks: number;
  rejectedEvidence: number;
  validFindings: number;
  /** Every AI finding that was kept has low confidence. */
  onlyLowConfidence: boolean;
  imagePartiallyReadable: boolean;
}

/**
 * Translates the gaps in an analysis into one plain level.
 * Points: reputation check missing 1, failed chunks 2, more than half of the
 * AI findings rejected 1, only weak findings 1, partly readable image 1.
 * 0 = low, 1 = medium, 2 or more = high.
 */
export function assessUncertainty(signals: UncertaintySignals): UncertaintyLevel {
  let points = 0;
  if (signals.safeBrowsingUnavailable) points += 1;
  if (signals.failedChunks > 0) points += 2;
  const reported = signals.rejectedEvidence + signals.validFindings;
  if (signals.rejectedEvidence > 0 && signals.rejectedEvidence / reported >= 0.5) points += 1;
  if (signals.validFindings > 0 && signals.onlyLowConfidence) points += 1;
  if (signals.imagePartiallyReadable) points += 1;
  return points === 0 ? "low" : points === 1 ? "medium" : "high";
}

export interface ReportInput {
  inputType: InputType;
  status: AnalysisStatus;
  /** Null when there is not enough evidence to calculate a percentage. */
  assessment: RiskAssessment | null;
  scamType: ScamType;
  safeBrowsing: SafeBrowsingStatus;
  rejectedEvidenceCount: number;
  chunks: { total: number; failed: number } | null;
  imageReadability: ImageReadability | null;
  geminiStatus?: GeminiStatus;
  geminiErrorCode?: string | null;
  uncertainty: UncertaintyLevel;
  /** Extra user-facing notes (failed ranges, resolved conflicts...). */
  extraNotices: readonly string[];
  /** Why the evidence was insufficient (only for that status). */
  insufficientReason?: string;
  config: ScoringConfig;
}

const SUBJECT: Record<InputType, string> = { text: "message", url: "URL", image: "image" };

function classify(input: ReportInput): string {
  const { inputType, status, assessment, scamType, safeBrowsing, uncertainty } = input;
  if (status === "insufficient_evidence") return "Insufficient evidence";
  if (status === "unavailable" || !assessment) return "Inconclusive";

  const { level, indicators } = assessment;
  const unverifiedLink = safeBrowsing === "unavailable";

  if (indicators.length === 0) {
    if (inputType === "url") return unverifiedLink ? "Unable to verify" : "No known threat detected";
    return uncertainty === "high" ? "Inconclusive" : "No phishing indicators detected";
  }
  if (level === "low") {
    return inputType === "url" && unverifiedLink ? "Unable to verify" : "Possibly suspicious (low confidence)";
  }
  if (indicators.some((item) => item.category === "safe_browsing_match")) {
    return "Phishing/Malicious URL (flagged by Google Safe Browsing)";
  }
  if (inputType === "url") {
    return indicators.some((item) => item.category === "lookalike_domain")
      ? "Phishing/Brand Impersonation (look-alike URL)"
      : "Suspicious URL";
  }
  return scamType === "none" ? "Suspicious message" : SCAM_TYPE_LABELS[scamType];
}

function topLabels(assessment: RiskAssessment, count: number): string {
  return [...assessment.indicators]
    .filter((item) => item.contribution > 0)
    .sort((a, b) => b.contribution - a.contribution)
    .slice(0, count)
    .map((item) => item.label.toLowerCase())
    .join(", ");
}

function buildSummary(input: ReportInput): string {
  const { inputType, status, assessment, safeBrowsing } = input;
  const subject = SUBJECT[inputType];

  if (status === "insufficient_evidence" || status === "unavailable" || !assessment) {
    if (input.inputType === "text" && input.geminiStatus === "complete" && safeBrowsing === "unavailable") {
      return "Gemini text analysis completed, but Google Safe Browsing could not verify the URL. No Risk Percentage was calculated, and this is not a sign that the message or link is safe.";
    }
    if (input.geminiStatus === "unavailable" && input.inputType === "text") {
      const code = input.geminiErrorCode ? ` (provider: ${input.geminiErrorCode})` : "";
      const urlStatus = safeBrowsing === "unavailable"
        ? "The URL reputation could not be checked."
        : safeBrowsing === "clear"
          ? "The URL reputation check found no known threat, but that is not proof of safety."
          : "The URL reputation check found a known threat.";
      return `Gemini text analysis is unavailable${code}. ${urlStatus} No Risk Percentage was calculated, and this is not a sign that the message is safe.`;
    }
    return `${input.insufficientReason ?? `There is not enough information in this ${subject} to judge it.`} No Risk Percentage was calculated, and this is not a sign that the ${subject} is safe.`;
  }

  const counted = assessment.indicators.filter((item) => item.contribution > 0).length;

  if (counted === 0) {
    if (inputType === "url") {
      return safeBrowsing === "unavailable"
        ? "Google Safe Browsing could not be reached and no suspicious patterns were found in the link itself. This URL has NOT been verified, so do not treat it as safe."
        : "Google Safe Browsing lists no known threat for this URL and no suspicious patterns were found. That does not guarantee it is safe.";
    }
    if (safeBrowsing === "unavailable") {
      return `The available text and URL checks are inconclusive; Google Safe Browsing could not verify the link, and this does not guarantee the message is safe.`;
    }
    if (input.geminiStatus === "unavailable") {
      return `Gemini text analysis is unavailable${input.geminiErrorCode ? ` (provider: ${input.geminiErrorCode})` : ""}. No text phishing indicators could be verified, and this does not guarantee the message is safe.`;
    }
    return `No phishing indicators were verified in this ${subject}. That does not guarantee it is safe, so stay careful with unexpected requests.`;
  }

  const labels = topLabels(assessment, 3);
  const plural = counted === 1 ? "red flag" : "red flags";
  const unverified =
    safeBrowsing === "unavailable" ? " The link could not be checked against Google Safe Browsing." : "";

  switch (assessment.level) {
    case "high":
      return `This ${subject} shows strong signs of phishing: ${counted} verified ${plural}, mainly ${labels}. Do not click links or share any information.${unverified}`;
    case "medium":
      return `This ${subject} has suspicious characteristics (${counted} verified ${plural}: ${labels}). Verify it through an official channel before acting on it.${unverified}`;
    default:
      return `Only minor indicators were found in this ${subject} (${labels}). This does not guarantee it is safe.${unverified}`;
  }
}

function buildMitigation(input: ReportInput): string[] {
  const { inputType, status, assessment } = input;

  if (status === "insufficient_evidence" || !assessment) {
    return [
      inputType === "image"
        ? "Try again with a sharper screenshot that shows the whole message."
        : "Try again with the complete message or link.",
      "Do not rely on this result. When in doubt, verify through the official website, app or customer service.",
      "Never share passwords, PINs or OTPs through unverified channels.",
    ];
  }

  const avoid =
    inputType === "url"
      ? "Do not open this URL or enter any personal data, passwords, PINs or OTPs on it."
      : "Avoid clicking suspicious links, especially those requesting personal information or threatening account suspension.";

  const common = [
    avoid,
    "Verify announcements through official websites, mobile apps, or customer service.",
    "Never share sensitive information such as passwords, PINs, or OTPs through unverified channels.",
    "Report suspicious messages to the institution concerned and delete them to prevent accidental access.",
    "If you have already clicked the link or shared information, immediately contact your bank to secure your account and prevent potential financial losses.",
  ];

  if (assessment.level === "low") {
    return [
      inputType === "url" && input.safeBrowsing === "unavailable"
        ? "This link could not be verified. Do not enter personal data on it until you have confirmed it through an official channel."
        : "Stay cautious with unexpected requests, even when no clear red flags were found.",
      common[1] as string,
      common[2] as string,
    ];
  }
  return common;
}

function buildNotices(input: ReportInput): string[] {
  const { inputType, safeBrowsing, rejectedEvidenceCount, chunks, imageReadability } = input;
  const notices: string[] = [];

  if (input.geminiStatus === "unavailable") {
    const code = input.geminiErrorCode ? ` (error code: ${input.geminiErrorCode})` : "";
    notices.push(`Gemini text analysis is unavailable${code}, so no AI text evidence was used.`);
  } else if (input.geminiStatus === "partial") {
    notices.push("Part of the Gemini text analysis was unavailable; only successfully verified text findings are included.");
  }

  if (safeBrowsing === "unavailable") {
    notices.push(
      "Google Safe Browsing could not be reached, so the link has not been checked against Google's list. Finding no suspicious patterns is not the same as being safe.",
    );
  } else if (safeBrowsing === "clear") {
    notices.push("Google Safe Browsing lists no known threat for the checked link, but a new phishing site may not be listed yet.");
  }

  if (chunks && chunks.failed > 0) {
    notices.push(
      `${chunks.failed} of ${chunks.total} parts of the message could not be analyzed, so this result may be incomplete.`,
    );
  }

  if (imageReadability === "partial") {
    notices.push("Some text in the image was hard to read, so the analysis only covers the readable part.");
  }
  if (inputType === "image") {
    notices.push("Quotes from an image come from the AI's reading of it and cannot be checked independently.");
  }

  if (rejectedEvidenceCount > 0) {
    const noun = rejectedEvidenceCount === 1 ? "AI finding was" : "AI findings were";
    notices.push(
      `${rejectedEvidenceCount} ${noun} discarded because the quoted evidence could not be verified in your ${inputType === "url" ? "input" : SUBJECT[inputType]}.`,
    );
  }

  notices.push(...input.extraNotices);
  return notices;
}

const EMPTY_BREAKDOWN: ScanResult["severityBreakdown"] = {
  high: { count: 0, share: 0 },
  medium: { count: 0, share: 0 },
  low: { count: 0, share: 0 },
};

/** Assembles the final, frontend-ready result from verified data only. */
export function buildScanResult(input: ReportInput): ScanResult {
  const { assessment, config } = input;
  return {
    inputType: input.inputType,
    analysisStatus: input.status,
    riskPercentage: assessment ? assessment.percentage : null,
    riskLevel: assessment ? assessment.level : null,
    classification: classify(input),
    summary: buildSummary(input),
    indicators: assessment ? assessment.indicators : [],
    severityBreakdown: assessment ? assessment.severityBreakdown : EMPTY_BREAKDOWN,
    mitigation: buildMitigation(input),
    notices: buildNotices(input),
    analysis: {
      uncertainty: input.uncertainty,
      chunks: input.chunks,
      imageReadability: input.imageReadability,
      geminiStatus: input.geminiStatus ?? "not_applicable",
      geminiErrorCode: input.geminiErrorCode ?? null,
    },
    meta: {
      scoringVersion: config.version,
      thresholds: { ...config.thresholds },
      rejectedEvidenceCount: input.rejectedEvidenceCount,
      safeBrowsing: input.safeBrowsing,
      disclaimer: PERCENTAGE_DISCLAIMER,
    },
  };
}
