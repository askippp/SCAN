import { z } from "zod";
import { DEFAULT_LIMITS } from "./limits.ts";

/* -------------------------------------------------------------------------- */
/*  Requests                                                                   */
/* -------------------------------------------------------------------------- */

/** Absolute ceiling for any configured text limit (protects the server). */
export const HARD_INPUT_CEILING = 100_000;

/** POST /api/analyze body. The server rebuilds this with its configured limit. */
export function createTextRequestSchema(maxChars: number) {
  return z.object({
    text: z
      .string()
      .trim()
      .min(1, "Please enter a message to scan.")
      .max(maxChars, `The message is too long. The maximum is ${maxChars.toLocaleString("en-US")} characters.`),
  });
}

/** POST /api/check-url body. */
export function createUrlRequestSchema(maxChars: number) {
  return z.object({
    url: z
      .string()
      .trim()
      .min(1, "Please enter a URL to check.")
      .max(maxChars, `The URL is too long. The maximum is ${maxChars} characters.`),
  });
}

export const TextRequestSchema = createTextRequestSchema(DEFAULT_LIMITS.inputMaxChars);
export const UrlRequestSchema = createUrlRequestSchema(DEFAULT_LIMITS.urlMaxChars);

export type TextRequest = z.infer<typeof TextRequestSchema>;
export type UrlRequest = z.infer<typeof UrlRequestSchema>;

/* -------------------------------------------------------------------------- */
/*  Indicator vocabulary                                                       */
/* -------------------------------------------------------------------------- */

/** Categories the AI is allowed to report (message and image analysis). */
export const TEXT_INDICATOR_CATEGORIES = [
  "urgency",
  "threat_consequence",
  "psychological_manipulation",
  "impersonation",
  "credential_request",
  "sensitive_info_request",
  "suspicious_link",
  "other_social_engineering",
] as const;

/** Categories produced only by deterministic server-side URL analysis. */
export const URL_INDICATOR_CATEGORIES = [
  "safe_browsing_match",
  "lookalike_domain",
  "ip_address_host",
  "punycode_domain",
  "credentials_in_url",
  "excessive_subdomains",
  "suspicious_tld",
  "url_shortener",
  "insecure_protocol",
  "sensitive_keywords_in_url",
  "unusual_encoding",
  "redirect_parameter",
  "nonstandard_port",
] as const;

export const INDICATOR_CATEGORIES = [
  ...TEXT_INDICATOR_CATEGORIES,
  ...URL_INDICATOR_CATEGORIES,
] as const;

export const INDICATOR_SOURCES = ["gemini", "url_heuristic", "safe_browsing"] as const;

export const SCAM_TYPES = [
  "bank_impersonation",
  "government_impersonation",
  "delivery_scam",
  "prize_scam",
  "investment_scam",
  "account_takeover",
  "job_scam",
  "tech_support_scam",
  "personal_relationship_scam",
  "other_phishing",
  "none",
] as const;

export const CONFIDENCE_LEVELS = ["high", "medium", "low"] as const;

export type TextIndicatorCategory = (typeof TEXT_INDICATOR_CATEGORIES)[number];
export type IndicatorCategory = (typeof INDICATOR_CATEGORIES)[number];
export type IndicatorSource = (typeof INDICATOR_SOURCES)[number];
export type ScamType = (typeof SCAM_TYPES)[number];
export type Confidence = (typeof CONFIDENCE_LEVELS)[number];

/* -------------------------------------------------------------------------- */
/*  AI output (Gemini)                                                         */
/* -------------------------------------------------------------------------- */

export const GEMINI_EVIDENCE_MAX_LENGTH = 300;

/** A single AI finding, exactly as Gemini must produce it. */
export const GeminiFindingSchema = z.object({
  category: z.enum(TEXT_INDICATOR_CATEGORIES),
  evidence: z.string().min(1).max(GEMINI_EVIDENCE_MAX_LENGTH),
  explanation: z.string().min(1).max(800),
  confidence: z.enum(CONFIDENCE_LEVELS),
});

/** Same shape, but a missing/invalid confidence becomes "medium" instead of failing. */
export const GeminiFindingLenientSchema = GeminiFindingSchema.extend({
  confidence: z.enum(CONFIDENCE_LEVELS).catch("medium"),
});

export type GeminiFinding = z.infer<typeof GeminiFindingSchema>;

/** Structure Gemini must follow for a text excerpt (sent as the response JSON schema). */
export const GeminiAnalysisSchema = z.object({
  findings: z.array(GeminiFindingSchema).max(12),
  scamType: z.enum(SCAM_TYPES),
});

/** Checked on the way back; individual findings stay `unknown` until validated. */
export const GeminiEnvelopeSchema = z.object({
  findings: z.array(z.unknown()).max(30),
  scamType: z.enum(SCAM_TYPES).catch("none"),
});

export type GeminiEnvelope = z.infer<typeof GeminiEnvelopeSchema>;

export const IMAGE_READABILITY = ["clear", "partial", "unreadable"] as const;
export type ImageReadability = (typeof IMAGE_READABILITY)[number];

export const IMAGE_TEXT_MAX_LENGTH = 20_000;

/** Structure Gemini must follow for an image. */
export const ImageAnalysisSchema = z.object({
  readability: z.enum(IMAGE_READABILITY),
  extractedText: z.string().max(IMAGE_TEXT_MAX_LENGTH),
  findings: z.array(GeminiFindingSchema).max(12),
  urls: z.array(z.string().max(2048)).max(10),
  scamType: z.enum(SCAM_TYPES),
});

export const ImageEnvelopeSchema = z.object({
  readability: z.enum(IMAGE_READABILITY),
  extractedText: z.string().max(IMAGE_TEXT_MAX_LENGTH),
  findings: z.array(z.unknown()).max(30),
  urls: z.array(z.unknown()).max(30),
  scamType: z.enum(SCAM_TYPES).catch("none"),
});

export type ImageEnvelope = z.infer<typeof ImageEnvelopeSchema>;

/* -------------------------------------------------------------------------- */
/*  Response (shared by backend and frontend)                                  */
/* -------------------------------------------------------------------------- */

export const RISK_LEVELS = ["low", "medium", "high"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const INPUT_TYPES = ["text", "url", "image"] as const;
export type InputType = (typeof INPUT_TYPES)[number];

export const ANALYSIS_STATUSES = ["complete", "partial", "unavailable", "insufficient_evidence"] as const;
export type AnalysisStatus = (typeof ANALYSIS_STATUSES)[number];

export const GEMINI_STATUSES = ["complete", "partial", "unavailable", "not_applicable"] as const;
export type GeminiStatus = (typeof GEMINI_STATUSES)[number];

export const UNCERTAINTY_LEVELS = ["low", "medium", "high"] as const;
export type UncertaintyLevel = (typeof UNCERTAINTY_LEVELS)[number];

/**
 * clear = reputation service answered, nothing known.
 * flagged = confirmed threat. unavailable = could not verify (NOT "safe").
 */
export const SAFE_BROWSING_STATUSES = ["clear", "flagged", "unavailable", "not_applicable"] as const;
export type SafeBrowsingStatus = (typeof SAFE_BROWSING_STATUSES)[number];

export const IndicatorResultSchema = z.object({
  category: z.enum(INDICATOR_CATEGORIES),
  label: z.string(),
  explanation: z.string(),
  evidence: z.string().nullable(),
  source: z.enum(INDICATOR_SOURCES),
  weight: z.number(),
  /** Points this indicator added to the Risk Percentage after de-duplication and caps. */
  contribution: z.number(),
  confidence: z.enum(CONFIDENCE_LEVELS).nullable(),
  /** "uncertain" = supported by the text but reported with low confidence. */
  quality: z.enum(["confirmed", "uncertain"]),
  position: z.object({ start: z.number().int(), end: z.number().int() }).nullable(),
});

const SeverityTierSchema = z.object({
  count: z.number().int().nonnegative(),
  /** Share (0..1) of the total percentage contributed by indicators of this tier. */
  share: z.number().min(0).max(1),
});

export const ScanResultSchema = z.object({
  inputType: z.enum(INPUT_TYPES),
  analysisStatus: z.enum(ANALYSIS_STATUSES),
  /** 0-100, or null when there is not enough evidence to calculate one. */
  riskPercentage: z.number().int().min(0).max(100).nullable(),
  riskLevel: z.enum(RISK_LEVELS).nullable(),
  classification: z.string(),
  summary: z.string(),
  indicators: z.array(IndicatorResultSchema),
  severityBreakdown: z.object({
    high: SeverityTierSchema,
    medium: SeverityTierSchema,
    low: SeverityTierSchema,
  }),
  mitigation: z.array(z.string()),
  /** Plain-language limitations and warnings for the user. */
  notices: z.array(z.string()),
  analysis: z.object({
    uncertainty: z.enum(UNCERTAINTY_LEVELS),
    chunks: z.object({ total: z.number().int(), failed: z.number().int() }).nullable(),
    imageReadability: z.enum(IMAGE_READABILITY).nullable(),
    geminiStatus: z.enum(GEMINI_STATUSES).default("not_applicable"),
    geminiErrorCode: z.string().nullable().default(null),
  }),
  meta: z.object({
    scoringVersion: z.string(),
    thresholds: z.object({ medium: z.number(), high: z.number() }),
    rejectedEvidenceCount: z.number().int().nonnegative(),
    safeBrowsing: z.enum(SAFE_BROWSING_STATUSES),
    disclaimer: z.string(),
  }),
});

export type IndicatorResult = z.infer<typeof IndicatorResultSchema>;
export type ScanResult = z.infer<typeof ScanResultSchema>;

export const ScanErrorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export type ScanErrorResponse = z.infer<typeof ScanErrorResponseSchema>;
