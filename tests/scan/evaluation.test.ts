import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeMetrics, computeMetricsByType, decide, formatReport, runBenchmark, type BenchmarkRecord } from "../../src/lib/scan/evaluation.ts";
import { scanText, scanUrl } from "../../src/lib/scan/scan-service.ts";
import { fakeText, makeDeps, unavailable } from "./helpers.ts";

const o = (label: "phishing" | "legitimate", decision: "phishing" | "legitimate" | "abstain") => ({ label, decision });

describe("computeMetrics", () => {
  it("computes the confusion matrix and every rate from a known example", () => {
    // 6 phishing: 4 caught, 2 missed. 4 legitimate: 3 correct, 1 false alarm.
    const outcomes = [
      ...Array.from({ length: 4 }, () => o("phishing", "phishing")),
      ...Array.from({ length: 2 }, () => o("phishing", "legitimate")),
      ...Array.from({ length: 3 }, () => o("legitimate", "legitimate")),
      o("legitimate", "phishing"),
    ];
    const m = computeMetrics(outcomes);
    assert.deepEqual([m.tp, m.fp, m.tn, m.fn], [4, 1, 3, 2]);
    assert.equal(m.accuracy, 7 / 10);
    assert.equal(m.precision, 4 / 5);
    assert.equal(m.recall, 4 / 6);
    assert.ok(Math.abs((m.f1 ?? 0) - (2 * (4 / 5) * (4 / 6)) / (4 / 5 + 4 / 6)) < 1e-12);
    assert.equal(m.falsePositiveRate, 1 / 4);
    assert.equal(m.falseNegativeRate, 2 / 6);
    assert.equal(m.coverage, 1);
  });

  it("reports abstentions separately instead of counting them as correct", () => {
    const m = computeMetrics([o("phishing", "phishing"), o("phishing", "abstain"), o("legitimate", "abstain"), o("legitimate", "legitimate")]);
    assert.equal(m.abstained, 2);
    assert.equal(m.evaluated, 2);
    assert.equal(m.coverage, 0.5);
    assert.equal(m.accuracy, 1);
  });

  it("returns null (not NaN or 0) when a rate has no data", () => {
    const m = computeMetrics([]);
    assert.deepEqual([m.accuracy, m.precision, m.recall, m.f1, m.falsePositiveRate, m.falseNegativeRate, m.coverage], [null, null, null, null, null, null, null]);
    const onlyLegit = computeMetrics([o("legitimate", "legitimate")]);
    assert.equal(onlyLegit.recall, null);
    assert.equal(onlyLegit.falsePositiveRate, 0);
  });

  it("splits by input type", () => {
    const grouped = computeMetricsByType([
      { id: "1", type: "text", riskPercentage: 90, ...o("phishing", "phishing") },
      { id: "2", type: "url", riskPercentage: 0, ...o("legitimate", "legitimate") },
    ]);
    assert.equal(grouped.text.total, 1);
    assert.equal(grouped.url.total, 1);
    assert.equal(grouped.image.total, 0);
    assert.equal(grouped.overall.total, 2);
  });
});

describe("decide + runBenchmark", () => {
  const records: BenchmarkRecord[] = [
    { id: "t1", type: "text", label: "phishing", input: "Segera kirim kode OTP Anda sekarang juga ke nomor ini" },
    { id: "t2", type: "text", label: "legitimate", input: "Halo, rapat dipindah ke jam tiga sore ya, terima kasih." },
    { id: "u1", type: "url", label: "legitimate", input: "https://example.com/halo" },
    { id: "bad", type: "text", label: "phishing", input: "ini akan gagal dipindai" },
  ];

  it("maps results to decisions (unverifiable URLs abstain) and records scan errors without stopping", async () => {
    const run = await runBenchmark(records, async (record) => {
      if (record.id === "bad") throw new Error("API down");
      if (record.type === "url") return scanUrl(record.input ?? "", makeDeps({ checkUrls: async () => unavailable }));
      const findings = record.label === "phishing" ? [{ category: "credential_request", evidence: "kirim kode OTP" }] : [];
      return scanText(record.input ?? "", makeDeps({ analyzeText: fakeText(findings) }));
    });
    assert.deepEqual(run.outcomes.map((item) => [item.id, item.decision]), [["t1", "phishing"], ["t2", "legitimate"], ["u1", "abstain"]]);
    assert.deepEqual(run.errors, [{ id: "bad", message: "API down" }]);
    const report = formatReport(computeMetricsByType(run.outcomes), run.errors);
    assert.match(report, /\| overall \| 3 \| 2 \| 1 \|/);
    assert.match(report, /1 sample\(s\) could not be scanned/);
  });

  it("lets the positive threshold be medium or high", async () => {
    const medium = await scanText("Tolong kirim kode OTP yang masuk ke HP Anda sekarang juga", makeDeps({ analyzeText: fakeText([{ category: "credential_request", evidence: "kirim kode OTP" }]) }));
    assert.equal(decide(medium, "medium"), "phishing");
    assert.equal(decide(medium, "high"), "legitimate");
  });
});
