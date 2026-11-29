import { resolveConflicts } from "./conflict-resolver.ts";
import {
  buildSearchIndex,
  dedupeFindings,
  locateEvidenceInIndex,
  validateFindings,
} from "./evidence-validator.ts";
import { ScanError } from "./errors.ts";
import { createGeminiTransport, type TransportDeps } from "./gemini-client.ts";
import { createGeminiTextAnalyzer, type TextAnalysis, type TextAnalyzer } from "./gemini-analyzer.ts";
import { createGeminiImageAnalyzer, type ImageAnalyzer } from "./image-analyzer.ts";
import type { ValidatedImage } from "./image-validator.ts";
import { extractUrls } from "./input-classifier.ts";
import { assessUncertainty, buildScanResult } from "./report-builder.ts";
import { calculateRiskPercentage } from "./risk-scoring.ts";
import { loadRuntimeConfig, type RuntimeConfig } from "./runtime-config.ts";
import {
  createSafeBrowsingChecker,
  reputationToFindings,
  type UrlReputation,
  type UrlReputationChecker,
} from "./safe-browsing.ts";
import type { ImageReadability, SafeBrowsingStatus, ScamType, ScanResult } from "./schemas.ts";
import type { IndicatorFinding } from "./types.ts";
import { getDefaultGeminiLimiter } from "./gemini-limiter.ts";
import { analyzeUrlHeuristics, parseUserUrl, type ParsedUrl } from "./url-analyzer.ts";

export interface ScanDependencies {
  analyzeText: TextAnalyzer;
  analyzeImage: ImageAnalyzer;
  checkUrls: UrlReputationChecker;
  config: RuntimeConfig;
}

/** Wires the real Gemini and Safe Browsing clients from the central config. */
export function createDefaultDependencies(config: RuntimeConfig = loadRuntimeConfig(), transportDeps: TransportDeps = {}): ScanDependencies {
  const { gemini, safeBrowsing, limits } = config;
  const geminiLimiter = getDefaultGeminiLimiter(config.geminiLimiter);
  const transport = createGeminiTransport({
    apiKey: gemini.apiKey,
    model: gemini.model,
    maxRetries: gemini.maxRetries,
    preflightModelCheck: gemini.preflightModelCheck,
  }, { ...transportDeps, limiter: transportDeps.limiter ?? geminiLimiter });

  return {
    analyzeText: createGeminiTextAnalyzer(transport, {
      chunkSizeChars: limits.chunkSizeChars,
      chunkOverlapChars: limits.chunkOverlapChars,
      concurrency: gemini.concurrency,
      totalDeadlineMs: gemini.totalDeadlineMs,
      requestTimeoutMs: gemini.requestTimeoutMs,
    }),
    analyzeImage: createGeminiImageAnalyzer(transport, {
      requestTimeoutMs: gemini.imageRequestTimeoutMs,
      totalDeadlineMs: gemini.totalDeadlineMs,
    }),
    checkUrls: createSafeBrowsingChecker({ apiKey: safeBrowsing.apiKey, timeoutMs: safeBrowsing.timeoutMs }),
    config,
  };
}

/* -------------------------------------------------------------------------- */
/*  Shared helpers                                                             */
/* -------------------------------------------------------------------------- */

interface LinkCandidate {
  /** The link as it appears in the user's content. */
  display: string;
  parsed: ParsedUrl;
}

const NO_LINKS: UrlReputation = { status: "clear", threats: new Map() };

function toLinks(candidates: readonly string[], max: number): LinkCandidate[] {
  const links: LinkCandidate[] = [];
  const seen = new Set<string>();
  for (const display of candidates) {
    if (links.length >= max) break;
    try {
      const parsed = parseUserUrl(display);
      if (seen.has(parsed.href)) continue;
      seen.add(parsed.href);
      links.push({ display, parsed });
    } catch {
      // Not a parseable link: the AI may still mention it, we just skip the URL checks.
    }
  }
  return links;
}

function safeBrowsingStatus(reputation: UrlReputation, hasLinks: boolean): SafeBrowsingStatus {
  return hasLinks ? reputation.status : "not_applicable";
}

/** Deterministic findings for links: Safe Browsing matches + URL pattern checks. */
function findLinkFindings(links: readonly LinkCandidate[], reputation: UrlReputation): IndicatorFinding[] {
  const displayByHref = new Map(links.map((link) => [link.parsed.href, link.display]));
  return [
    ...reputationToFindings(reputation, (href) => displayByHref.get(href) ?? href),
    ...links.flatMap((link) => analyzeUrlHeuristics(link.parsed)),
  ];
}

function countAnalyzable(text: string): number {
  return (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
}

function mostCommon(types: readonly ScamType[]): ScamType {
  const counts = new Map<ScamType, number>();
  for (const type of types) {
    if (type !== "none") counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  let best: ScamType = "none";
  let bestCount = 0;
  for (const [type, count] of counts) {
    if (count > bestCount) {
      best = type;
      bestCount = count;
    }
  }
  return best;
}

function formatRange(start: number, end: number): string {
  return `${start.toLocaleString("en-US")}\u2013${end.toLocaleString("en-US")}`;
}

function insufficient(
  input: "text" | "url" | "image",
  deps: ScanDependencies,
  reason: string,
  imageReadability: ImageReadability | null = null,
): ScanResult {
  return buildScanResult({
    inputType: input,
    status: "insufficient_evidence",
    assessment: null,
    scamType: "none",
    safeBrowsing: "not_applicable",
    rejectedEvidenceCount: 0,
    chunks: null,
    imageReadability,
    geminiStatus: input === "image" ? "not_applicable" : "not_applicable",
    geminiErrorCode: null,
    uncertainty: "high",
    extraNotices: [],
    insufficientReason: reason,
    config: deps.config.scoring,
  });
}

/* -------------------------------------------------------------------------- */
/*  Text                                                                       */
/* -------------------------------------------------------------------------- */

export async function scanText(rawText: string, deps: ScanDependencies): Promise<ScanResult> {
  const { limits, scoring } = deps.config;
  const text = rawText.trim();

  if (text.length === 0) throw new ScanError("INVALID_REQUEST", "Please enter a message to scan.", 400);
  if (text.length > limits.inputMaxChars) {
    throw new ScanError(
      "PAYLOAD_TOO_LARGE",
      `The message is too long. The maximum is ${limits.inputMaxChars.toLocaleString("en-US")} characters.`,
      413,
    );
  }

  const links = toLinks(extractUrls(text), limits.maxUrlsPerInput);
  if (countAnalyzable(text) < limits.minAnalyzableChars && links.length === 0) {
    return insufficient("text", deps, "This message is too short to judge.");
  }

  const [geminiOutcome, reputationOutcome] = await Promise.allSettled([
    deps.analyzeText(text),
    links.length > 0 ? deps.checkUrls(links.map((link) => link.parsed.href)) : Promise.resolve(NO_LINKS),
  ]);

  let analysis: TextAnalysis | null = null;
  let geminiErrorCode: string | null = null;
  if (geminiOutcome.status === "fulfilled") {
    analysis = geminiOutcome.value;
  } else {
    geminiErrorCode = geminiOutcome.reason instanceof ScanError
      ? geminiOutcome.reason.code
      : "AI_UNAVAILABLE";
  }

  let reputation: UrlReputation;
  if (reputationOutcome.status === "fulfilled") {
    reputation = reputationOutcome.value;
  } else {
    reputation = { status: "unavailable", threats: new Map() };
  }

  if (!analysis) {
    if (links.length === 0) {
      const reason = geminiOutcome.status === "rejected" ? geminiOutcome.reason : new ScanError("AI_UNAVAILABLE", "The AI analysis service is unavailable.", 502);
      throw reason;
    }

    const deterministic = findLinkFindings(links, reputation);
    const resolution = resolveConflicts(deterministic, reputation);
    const assessment = resolution.kept.length > 0 ? calculateRiskPercentage(resolution.kept, scoring) : null;
    const status: "partial" | "unavailable" = resolution.kept.length > 0
      ? "partial"
      : reputation.status === "clear"
        ? "partial"
        : reputation.status === "unavailable"
          ? "unavailable"
          : "partial";

    return buildScanResult({
      inputType: "text",
      status,
      assessment,
      scamType: "none",
      safeBrowsing: safeBrowsingStatus(reputation, links.length > 0),
      rejectedEvidenceCount: 0,
      chunks: null,
      imageReadability: null,
      geminiStatus: "unavailable",
      geminiErrorCode,
      uncertainty: "high",
      extraNotices: [`Gemini text analysis is unavailable${geminiErrorCode ? ` (error code: ${geminiErrorCode})` : ""}. No AI text evidence was used.`],
      config: scoring,
    });
  }

  const index = buildSearchIndex(text);
  const reported = [];
  const scamTypes: ScamType[] = [];
  let rejectedEvidenceCount = 0;
  const failedRanges: Array<{ start: number; end: number }> = [];

  for (const outcome of analysis.outcomes) {
    if (outcome.error || !outcome.envelope) {
      failedRanges.push({ start: outcome.chunk.start, end: outcome.chunk.end });
      continue;
    }
    const { valid, rejected } = validateFindings(text, outcome.envelope.findings, {
      index,
      window: { start: outcome.chunk.start, end: outcome.chunk.end },
    });
    rejectedEvidenceCount += rejected.filter((item) => item.reason !== "duplicate").length;
    if (valid.length > 0) scamTypes.push(outcome.envelope.scamType);
    reported.push(...valid);
  }

  // The same evidence can be reported by two chunks that overlap: count it once.
  const { kept: aiFindings } = dedupeFindings(reported);
  const resolution = resolveConflicts([...aiFindings, ...findLinkFindings(links, reputation)], reputation);
  const failedChunks = failedRanges.length;
  const hasUsableEvidence = resolution.kept.length > 0;
  const incompleteUrlReputation = links.length > 0 && reputation.status === "unavailable";
  const assessment = hasUsableEvidence
    ? calculateRiskPercentage(resolution.kept, scoring)
    : incompleteUrlReputation
      ? null
      : calculateRiskPercentage(resolution.kept, scoring);

  const extraNotices = [
    ...failedRanges.map(
      (range) =>
        `Part of the message (characters ${formatRange(range.start, range.end)}) could not be analyzed because the AI service failed or ran out of time.`,
    ),
    ...resolution.conflicts.map((conflict) => conflict.reason),
  ];

  const keptAi = resolution.kept.filter((item) => item.source === "gemini");
  const status = failedChunks > 0 || reputation.status === "unavailable" ? "partial" : "complete";
  const chunks = analysis.outcomes.length > 1 || failedChunks > 0
    ? { total: analysis.outcomes.length, failed: failedChunks }
    : null;

  return buildScanResult({
    inputType: "text",
    status,
    assessment,
    scamType: keptAi.length > 0 ? mostCommon(scamTypes) : "none",
    safeBrowsing: safeBrowsingStatus(reputation, links.length > 0),
    rejectedEvidenceCount,
    chunks,
    imageReadability: null,
    geminiStatus: failedChunks > 0 ? "partial" : "complete",
    geminiErrorCode: null,
    uncertainty: assessUncertainty({
      safeBrowsingUnavailable: links.length > 0 && reputation.status === "unavailable",
      failedChunks,
      rejectedEvidence: rejectedEvidenceCount,
      validFindings: keptAi.length,
      onlyLowConfidence: keptAi.length > 0 && keptAi.every((item) => item.confidence === "low"),
      imagePartiallyReadable: false,
    }),
    extraNotices,
    config: scoring,
  });
}

/* -------------------------------------------------------------------------- */
/*  URL                                                                        */
/* -------------------------------------------------------------------------- */

export async function scanUrl(rawUrl: string, deps: ScanDependencies): Promise<ScanResult> {
  const { scoring } = deps.config;
  const parsed = parseUserUrl(rawUrl);
  const links: LinkCandidate[] = [{ display: rawUrl.trim(), parsed }];
  const reputation = await deps.checkUrls([parsed.href]);

  const assessment = calculateRiskPercentage(findLinkFindings(links, reputation), scoring);

  return buildScanResult({
    inputType: "url",
    status: "complete",
    assessment,
    scamType: "none",
    safeBrowsing: safeBrowsingStatus(reputation, true),
    rejectedEvidenceCount: 0,
    chunks: null,
    imageReadability: null,
    uncertainty: assessUncertainty({
      safeBrowsingUnavailable: reputation.status === "unavailable",
      failedChunks: 0,
      rejectedEvidence: 0,
      validFindings: 0,
      onlyLowConfidence: false,
      imagePartiallyReadable: false,
    }),
    extraNotices: [],
    config: scoring,
  });
}

/* -------------------------------------------------------------------------- */
/*  Image                                                                      */
/* -------------------------------------------------------------------------- */

export async function scanImage(image: ValidatedImage, deps: ScanDependencies): Promise<ScanResult> {
  const { limits, scoring } = deps.config;
  const analysis = await deps.analyzeImage(image);
  const readability = analysis.readability;
  const transcription = analysis.extractedText.trim();

  if (readability === "unreadable") {
    return insufficient(
      "image",
      deps,
      "The text in this image could not be read well enough to analyze it.",
      readability,
    );
  }

  const index = buildSearchIndex(transcription);

  // The model may only list URLs that really appear in what it transcribed.
  let rejectedEvidenceCount = 0;
  const modelUrls: string[] = [];
  for (const candidate of analysis.urls) {
    if (typeof candidate === "string" && locateEvidenceInIndex(index, candidate).found) modelUrls.push(candidate.trim());
    else rejectedEvidenceCount += 1;
  }
  const links = toLinks([...extractUrls(transcription), ...modelUrls], limits.maxUrlsPerInput);

  if (countAnalyzable(transcription) < limits.minAnalyzableChars && links.length === 0) {
    return insufficient("image", deps, "There is too little readable text in this image to analyze.", readability);
  }

  const reputation = links.length > 0 ? await deps.checkUrls(links.map((link) => link.parsed.href)) : NO_LINKS;

  // Evidence must exist in the transcription. Offsets would refer to that
  // transcription rather than to anything the user can see, so they are dropped.
  const { valid, rejected } = validateFindings(transcription, analysis.findings, { index, omitPositions: true });
  rejectedEvidenceCount += rejected.filter((item) => item.reason !== "duplicate").length;

  const { kept: aiFindings } = dedupeFindings(valid);
  const resolution = resolveConflicts([...aiFindings, ...findLinkFindings(links, reputation)], reputation);
  const assessment = calculateRiskPercentage(resolution.kept, scoring);
  const keptAi = resolution.kept.filter((item) => item.source === "gemini");

  return buildScanResult({
    inputType: "image",
    status: readability === "partial" ? "partial" : "complete",
    assessment,
    scamType: keptAi.length > 0 ? analysis.scamType : "none",
    safeBrowsing: safeBrowsingStatus(reputation, links.length > 0),
    rejectedEvidenceCount,
    chunks: null,
    imageReadability: readability,
    geminiStatus: readability === "partial" ? "partial" : "complete",
    geminiErrorCode: null,
    uncertainty: assessUncertainty({
      safeBrowsingUnavailable: links.length > 0 && reputation.status === "unavailable",
      failedChunks: 0,
      rejectedEvidence: rejectedEvidenceCount,
      validFindings: keptAi.length,
      onlyLowConfidence: keptAi.length > 0 && keptAi.every((item) => item.confidence === "low"),
      imagePartiallyReadable: readability === "partial",
    }),
    extraNotices: resolution.conflicts.map((conflict) => conflict.reason),
    config: scoring,
  });
}
