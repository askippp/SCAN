import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chunkText } from "../../src/lib/scan/chunker.ts";
import { mapWithConcurrency } from "../../src/lib/scan/concurrency.ts";

const SENTENCE = "Ini adalah kalimat contoh untuk menguji pemecahan teks panjang. ";
const OPTIONS = { chunkSize: 4000, overlap: 400 };

function coverage(text: string, chunks: ReturnType<typeof chunkText>): number {
  const covered = new Uint8Array(text.length);
  for (const chunk of chunks) for (let i = chunk.start; i < chunk.end; i++) covered[i] = 1;
  return covered.reduce((gaps, value) => gaps + (value ? 0 : 1), 0);
}

describe("chunkText", () => {
  it("keeps short text as a single chunk with exact offsets", () => {
    const chunks = chunkText("pendek", OPTIONS);
    assert.deepEqual(chunks, [{ index: 0, start: 0, end: 6, text: "pendek" }]);
    assert.deepEqual(chunkText("", OPTIONS), []);
  });

  for (const [name, text] of [
    ["prose", SENTENCE.repeat(320)],
    ["paragraphs", Array.from({ length: 60 }, (_, i) => `Paragraf ${i}. ${SENTENCE.repeat(4)}`).join("\n\n")],
    ["no whitespace", "x".repeat(10_000)],
    ["emoji", "😀".repeat(5000)],
    ["20,000 chars", SENTENCE.repeat(400).slice(0, 20_000)],
  ] as const) {
    it(`never drops a character (${name})`, () => {
      const chunks = chunkText(text, OPTIONS);
      assert.equal(coverage(text, chunks), 0);
      assert.ok(chunks.every((chunk) => chunk.end - chunk.start <= OPTIONS.chunkSize));
      assert.ok(chunks.every((chunk) => text.slice(chunk.start, chunk.end) === chunk.text), "offsets map back to the original");
      assert.ok(chunks.every((chunk) => chunk.text.length > 0));
    });
  }

  it("overlaps neighbouring chunks by roughly the requested amount", () => {
    const chunks = chunkText(SENTENCE.repeat(320), OPTIONS);
    assert.ok(chunks.length > 4);
    for (let i = 1; i < chunks.length; i++) {
      const overlap = (chunks[i - 1]?.end ?? 0) - (chunks[i]?.start ?? 0);
      assert.ok(overlap >= 300 && overlap <= 500, `overlap ${overlap}`);
    }
  });

  it("prefers paragraph boundaries and never splits an emoji", () => {
    const text = Array.from({ length: 30 }, () => SENTENCE.repeat(5)).join("\n\n");
    const chunks = chunkText(text, OPTIONS);
    assert.ok(chunks.slice(0, -1).every((chunk) => /\n\s*\n$/.test(chunk.text) || chunk.text.endsWith(" ") || chunk.text.endsWith("\n")));

    const emoji = chunkText("😀".repeat(5000), OPTIONS);
    assert.ok(emoji.every((chunk) => !/[\ud800-\udbff]$/.test(chunk.text) && !/^[\udc00-\udfff]/.test(chunk.text)));
  });

  it("rejects impossible options", () => {
    assert.throws(() => chunkText("x".repeat(5000), { chunkSize: 4000, overlap: 3000 }), RangeError);
    assert.throws(() => chunkText("x", { chunkSize: 10, overlap: 0 }), RangeError);
  });
});

describe("mapWithConcurrency", () => {
  it("never runs more than the limit at once and keeps result order", async () => {
    let running = 0;
    let peak = 0;
    const results = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 10));
      running -= 1;
      return n * 2;
    });
    assert.equal(peak, 3);
    assert.deepEqual(results.map((r) => (r.status === "ok" ? r.value : null)), [2, 4, 6, 8, 10, 12, 14]);
  });

  it("isolates failures and skips unstarted work after an abort", async () => {
    const controller = new AbortController();
    const results = await mapWithConcurrency(
      [1, 2, 3, 4],
      1,
      async (n) => {
        if (n === 2) throw new Error("boom");
        if (n === 3) controller.abort();
        return n;
      },
      controller.signal,
    );
    assert.deepEqual(results.map((r) => r.status), ["ok", "error", "ok", "skipped"]);
  });
});
