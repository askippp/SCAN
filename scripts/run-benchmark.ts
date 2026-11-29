/**
 * Runs the labeled dataset through the REAL pipeline (needs API keys and
 * network) and writes accuracy / precision / recall / F1 / FPR / FNR.
 *
 *   npm run benchmark -- [--dataset benchmark/dataset] [--positive medium|high]
 *
 * See benchmark/README.md for the dataset format. Nothing here invents data:
 * with an empty dataset it only tells you so.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { computeMetricsByType, formatReport, runBenchmark, type BenchmarkRecord } from "../src/lib/scan/evaluation.ts";
import { validateImage } from "../src/lib/scan/image-validator.ts";
import { createDefaultDependencies, scanImage, scanText, scanUrl } from "../src/lib/scan/scan-service.ts";

function argument(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const dataset = resolve(argument("dataset", "benchmark/dataset"));
const positiveFrom = argument("positive", "medium") === "high" ? "high" : "medium";

function loadRecords(): BenchmarkRecord[] {
  const files = readdirSync(dataset).filter((name) => name.endsWith(".jsonl"));
  return files.flatMap((name) =>
    readFileSync(join(dataset, name), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line, index) => {
        const record = JSON.parse(line) as BenchmarkRecord;
        if (!record.id || !["text", "url", "image"].includes(record.type) || !["phishing", "legitimate"].includes(record.label)) {
          throw new Error(`${name}:${index + 1} is not a valid record`);
        }
        return record;
      }),
  );
}

const records = loadRecords();
if (records.length === 0) {
  console.log(`No labeled records found in ${dataset}. See benchmark/README.md for the format.`);
  process.exit(0);
}

const deps = createDefaultDependencies();
const run = await runBenchmark(
  records,
  async (record) => {
    if (record.type === "url") return scanUrl(record.input ?? "", deps);
    if (record.type === "text") return scanText(record.input ?? "", deps);
    const bytes = new Uint8Array(readFileSync(join(dataset, record.imagePath ?? "")));
    return scanImage(validateImage(bytes, undefined, deps.config.limits.imageMaxBytes), deps);
  },
  { positiveFrom },
);

const metrics = computeMetricsByType(run.outcomes);
const report = formatReport(metrics, run.errors);
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = resolve("benchmark/results");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `${stamp}.json`), JSON.stringify({ positiveFrom, metrics, outcomes: run.outcomes, errors: run.errors }, null, 2));
writeFileSync(join(outDir, `${stamp}.md`), report);
console.log(report);
console.log(`\nSaved to benchmark/results/${stamp}.{json,md}`);
