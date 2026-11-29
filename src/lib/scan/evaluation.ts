import type { ScanResult } from "./schemas.ts";

export type TrueLabel = "phishing" | "legitimate";
/** "abstain" = the system declined to judge (insufficient evidence or unable to verify). */
export type Decision = TrueLabel | "abstain";

export interface BenchmarkRecord {
  id: string;
  type: "text" | "url" | "image";
  /** Ground truth, assigned by a human reviewer. */
  label: TrueLabel;
  /** Message or URL (text and url records). */
  input?: string;
  /** Path to the image file, relative to the dataset folder (image records). */
  imagePath?: string;
  /** Where the sample came from (for auditing the dataset). */
  source?: string;
}

export interface Outcome {
  id: string;
  type: BenchmarkRecord["type"];
  label: TrueLabel;
  decision: Decision;
  riskPercentage: number | null;
}

export interface Metrics {
  total: number;
  evaluated: number;
  abstained: number;
  /** Share of samples the system was willing to judge. */
  coverage: number | null;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  accuracy: number | null;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  falsePositiveRate: number | null;
  falseNegativeRate: number | null;
}

const ratio = (numerator: number, denominator: number): number | null =>
  denominator === 0 ? null : numerator / denominator;

/**
 * Turns a scan result into a yes/no decision for evaluation.
 * Results the system itself marks as unverifiable are "abstain": they are
 * reported separately instead of being silently counted as correct.
 */
export function decide(result: ScanResult, positiveFrom: "medium" | "high" = "medium"): Decision {
  if (
    result.analysisStatus === "insufficient_evidence" ||
    result.riskLevel === null ||
    result.classification === "Unable to verify" ||
    result.classification === "Inconclusive"
  ) {
    return "abstain";
  }
  const positive = positiveFrom === "medium" ? result.riskLevel !== "low" : result.riskLevel === "high";
  return positive ? "phishing" : "legitimate";
}

export function computeMetrics(outcomes: ReadonlyArray<Pick<Outcome, "label" | "decision">>): Metrics {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let abstained = 0;

  for (const { label, decision } of outcomes) {
    if (decision === "abstain") abstained += 1;
    else if (label === "phishing") {
      if (decision === "phishing") tp += 1;
      else fn += 1;
    } else if (decision === "phishing") fp += 1;
    else tn += 1;
  }

  const evaluated = tp + fp + tn + fn;
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  return {
    total: outcomes.length,
    evaluated,
    abstained,
    coverage: ratio(evaluated, outcomes.length),
    tp,
    fp,
    tn,
    fn,
    accuracy: ratio(tp + tn, evaluated),
    precision,
    recall,
    f1: precision === null || recall === null || precision + recall === 0 ? null : (2 * precision * recall) / (precision + recall),
    falsePositiveRate: ratio(fp, fp + tn),
    falseNegativeRate: ratio(fn, fn + tp),
  };
}

export function computeMetricsByType(outcomes: readonly Outcome[]): Record<"overall" | "text" | "url" | "image", Metrics> {
  return {
    overall: computeMetrics(outcomes),
    text: computeMetrics(outcomes.filter((outcome) => outcome.type === "text")),
    url: computeMetrics(outcomes.filter((outcome) => outcome.type === "url")),
    image: computeMetrics(outcomes.filter((outcome) => outcome.type === "image")),
  };
}

export interface BenchmarkRun {
  outcomes: Outcome[];
  /** Samples that could not be scanned (API errors...). Excluded from the metrics. */
  errors: Array<{ id: string; message: string }>;
}

/** Runs `scan` over every record. A failing sample is recorded, not fatal. */
export async function runBenchmark(
  records: readonly BenchmarkRecord[],
  scan: (record: BenchmarkRecord) => Promise<ScanResult>,
  options: { positiveFrom?: "medium" | "high" } = {},
): Promise<BenchmarkRun> {
  const outcomes: Outcome[] = [];
  const errors: BenchmarkRun["errors"] = [];

  for (const record of records) {
    try {
      const result = await scan(record);
      outcomes.push({
        id: record.id,
        type: record.type,
        label: record.label,
        decision: decide(result, options.positiveFrom),
        riskPercentage: result.riskPercentage,
      });
    } catch (error) {
      errors.push({ id: record.id, message: error instanceof Error ? error.message : "unknown error" });
    }
  }
  return { outcomes, errors };
}

const pct = (value: number | null): string => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);

export function formatReport(metrics: ReturnType<typeof computeMetricsByType>, errors: BenchmarkRun["errors"]): string {
  const rows = (Object.entries(metrics) as Array<[string, Metrics]>).map(
    ([name, m]) =>
      `| ${name} | ${m.total} | ${m.evaluated} | ${m.abstained} | ${pct(m.accuracy)} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.f1)} | ${pct(m.falsePositiveRate)} | ${pct(m.falseNegativeRate)} |`,
  );
  return [
    "| Set | Samples | Evaluated | Abstained | Accuracy | Precision | Recall | F1 | FPR | FNR |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
    errors.length > 0 ? `${errors.length} sample(s) could not be scanned and are excluded.` : "All samples were scanned.",
  ].join("\n");
}
