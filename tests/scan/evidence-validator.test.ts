import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSearchIndex,
  dedupeFindings,
  locateEvidence,
  locateEvidenceInIndex,
  validateFindings,
} from "../../src/lib/scan/evidence-validator.ts";
import type { IndicatorFinding } from "../../src/lib/scan/types.ts";

const MESSAGE =
  "BCA: Akun Anda akan DIBLOKIR hari ini! Segera kirim kode OTP Anda ke kami lewat bit.ly/verif-bca agar tidak diblokir.";

describe("locateEvidence", () => {
  it("finds a verbatim quote and ignores case and extra whitespace", () => {
    assert.equal(locateEvidence(MESSAGE, "segera   kirim KODE otp anda").found, true);
  });

  it("rejects a paraphrase, an invented quote and partial words", () => {
    assert.deepEqual(locateEvidence(MESSAGE, "Please send your one-time password immediately"), { found: false, reason: "evidence_not_found" });
    assert.equal(locateEvidence(MESSAGE, "Segera kirim nomor PIN Anda").found, false);
    assert.equal(locateEvidence("Check your footprint report", "otp").found, false);
  });

  it("supports ellipsis only when every part exists in order", () => {
    assert.equal(locateEvidence(MESSAGE, "Akun Anda ... DIBLOKIR hari ini").found, true);
    assert.equal(locateEvidence(MESSAGE, "DIBLOKIR ... Akun Anda").found, false);
  });

  it("treats smart quotes and straight quotes as the same, and rejects very short evidence", () => {
    assert.equal(locateEvidence("It’s urgent, don’t wait", "It's urgent, don't wait").found, true);
    assert.deepEqual(locateEvidence(MESSAGE, "ab"), { found: false, reason: "evidence_too_short" });
  });

  it("reports exact character positions in the ORIGINAL text", () => {
    const result = locateEvidence(MESSAGE, "segera kirim kode otp anda");
    assert.ok(result.found);
    if (result.found) {
      assert.equal(MESSAGE.slice(result.position.start, result.position.end), "Segera kirim kode OTP Anda");
      assert.equal(result.text, "Segera kirim kode OTP Anda");
    }
  });

  it("keeps positions exact when the text has zero-width characters, full-width letters and emoji", () => {
    const tricky = "😀 Kirim\u200B OTP Ａnda sekarang 😀";
    const result = locateEvidence(tricky, "kirim otp anda sekarang");
    assert.ok(result.found);
    if (result.found) {
      const slice = tricky.slice(result.position.start, result.position.end);
      assert.ok(slice.startsWith("Kirim") && slice.endsWith("sekarang"), slice);
    }
  });

  it("prefers the chunk window for repeated phrases, and falls back outside it", () => {
    const text = `Segera klik tautan ini. ${"isi netral ".repeat(40)} Segera klik tautan ini.`;
    const index = buildSearchIndex(text);
    const second = text.lastIndexOf("Segera klik");
    const inWindow = locateEvidenceInIndex(index, "Segera klik tautan ini", { start: second - 5, end: text.length });
    assert.ok(inWindow.found && inWindow.position.start === second);
    const first = locateEvidenceInIndex(index, "Segera klik tautan ini", { start: 0, end: 40 });
    assert.ok(first.found && first.position.start === 0);
    const fallback = locateEvidenceInIndex(index, "Segera klik tautan ini", { start: 100, end: 200 });
    assert.ok(fallback.found, "falls back to the whole text when the window has no match");
  });
});

describe("validateFindings", () => {
  it("keeps real, relevant evidence and drops fabricated, irrelevant or malformed evidence", () => {
    const { valid, rejected } = validateFindings(MESSAGE, [
      { category: "credential_request", evidence: "kirim kode OTP Anda", explanation: "Asks for an OTP.", confidence: "high" },
      { category: "urgency", evidence: "Kami butuh jawaban dalam 5 menit", explanation: "Made up.", confidence: "high" },
      { category: "credential_request", evidence: "BCA:", explanation: "Real text, wrong category.", confidence: "high" },
      { category: "not_a_category", evidence: "BCA", explanation: "Bad structure." },
    ]);
    assert.equal(valid.length, 1);
    assert.equal(valid[0]?.category, "credential_request");
    assert.equal(valid[0]?.source, "gemini");
    assert.equal(valid[0]?.confidence, "high");
    assert.deepEqual(rejected.map((item) => item.reason).sort(), ["evidence_not_found", "evidence_not_relevant", "invalid_structure"]);
  });

  it("returns the user's own wording and a position, not the AI's", () => {
    const { valid } = validateFindings(MESSAGE, [{ category: "urgency", evidence: "SEGERA KIRIM", explanation: "Pressure.", confidence: "high" }]);
    assert.equal(valid[0]?.evidence, "Segera kirim");
    assert.deepEqual(valid[0]?.position, { start: MESSAGE.indexOf("Segera"), end: MESSAGE.indexOf("Segera") + 12 });
  });

  it("defaults a missing or invalid confidence to medium instead of failing", () => {
    const { valid } = validateFindings(MESSAGE, [
      { category: "urgency", evidence: "hari ini", explanation: "x" },
      { category: "threat_consequence", evidence: "DIBLOKIR", explanation: "x", confidence: "certain!!" },
    ]);
    assert.deepEqual(valid.map((item) => item.confidence), ["medium", "medium"]);
  });

  it("removes duplicates and falls back to the default explanation", () => {
    const { valid, rejected } = validateFindings(MESSAGE, [
      { category: "urgency", evidence: "hari ini", explanation: "  \n ", confidence: "high" },
      { category: "urgency", evidence: "Hari ini", explanation: "Same again.", confidence: "high" },
    ]);
    assert.equal(valid.length, 1);
    assert.match(valid[0]?.explanation ?? "", /act immediately/);
    assert.equal(rejected[0]?.reason, "duplicate");
  });

  it("can drop positions (used for text read from an image)", () => {
    const { valid } = validateFindings(MESSAGE, [{ category: "urgency", evidence: "hari ini", explanation: "x", confidence: "high" }], { omitPositions: true });
    assert.equal(valid[0]?.position, null);
  });
});

describe("dedupeFindings (chunk overlap)", () => {
  const make = (over: Partial<IndicatorFinding>): IndicatorFinding => ({
    category: "urgency",
    source: "gemini",
    evidence: "segera klik",
    explanation: "x",
    confidence: "medium",
    position: { start: 100, end: 111 },
    ...over,
  });

  it("merges the same evidence reported by two overlapping chunks", () => {
    const { kept, duplicates } = dedupeFindings([make({}), make({})]);
    assert.equal(kept.length, 1);
    assert.equal(duplicates, 1);
  });

  it("merges different wording whose positions overlap, keeping the more confident one", () => {
    const { kept } = dedupeFindings([
      make({ evidence: "segera klik", position: { start: 100, end: 111 }, confidence: "low" }),
      make({ evidence: "Segera klik tautan", position: { start: 100, end: 118 }, confidence: "high" }),
    ]);
    assert.equal(kept.length, 1);
    assert.equal(kept[0]?.confidence, "high");
  });

  it("keeps findings of different categories or in different places", () => {
    const { kept } = dedupeFindings([
      make({}),
      make({ category: "threat_consequence" }),
      make({ evidence: "segera klik lagi", position: { start: 900, end: 916 } }),
    ]);
    assert.equal(kept.length, 3);
  });
});
