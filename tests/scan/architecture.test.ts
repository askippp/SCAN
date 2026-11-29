import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, it } from "node:test";
import { formatFileSize, validateImageFile, validateTextInput } from "../../src/lib/input-validation.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const SRC = join(ROOT, "src");

function walk(dir: string, filter: (file: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full, filter) : filter(full) ? [full] : [];
  });
}

const IMPORT_PATTERN = /(?:import|export)\s[^'"]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^import\s+["']([^"']+)["']/gm;

function resolveImport(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/") ? join(SRC, specifier.slice(2)) : specifier.startsWith(".") ? resolve(dirname(from), specifier) : null;
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function reachableFrom(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT_PATTERN)) {
      const target = resolveImport(file, (match[1] ?? match[2] ?? match[3]) as string);
      if (target) queue.push(target);
    }
  }
  return seen;
}

const SERVER_ONLY = [
  "lib/scan/runtime-config.ts", "lib/scan/gemini-client.ts", "lib/scan/gemini-analyzer.ts", "lib/scan/image-analyzer.ts",
  "lib/scan/image-validator.ts", "lib/scan/scan-service.ts", "lib/scan/safe-browsing.ts", "lib/scan/api-handlers.ts",
  "lib/scan/logging.ts", "lib/rate-limit.ts", "lib/scan/url-analyzer.ts", "lib/scan/evidence-validator.ts",
].map((file) => join(SRC, file));

describe("secrets stay on the server", () => {
  const clientEntries = [
    ...walk(join(SRC, "components"), (file) => file.endsWith(".tsx")),
    join(SRC, "lib/scan-client.ts"),
    join(SRC, "lib/input-validation.ts"),
    join(SRC, "lib/share-text.ts"),
  ];
  const reachable = reachableFrom(clientEntries);

  it("traces the browser-reachable code (sanity check of this test)", () => {
    assert.ok(reachable.has(join(SRC, "lib/scan/schemas.ts")));
    assert.ok(reachable.has(join(SRC, "lib/scan/limits.ts")));
    assert.ok(reachable.size > 15);
  });

  it("never imports server-only modules (Gemini, Safe Browsing, config, handlers) into the browser bundle", () => {
    const leaked = SERVER_ONLY.filter((file) => reachable.has(file)).map((file) => relative(SRC, file));
    assert.deepEqual(leaked, []);
  });

  it("never reads process.env, or names a secret variable, in browser-reachable code", () => {
    for (const file of reachable) {
      const source = readFileSync(file, "utf8");
      assert.ok(!/process\.env/.test(source), `${relative(SRC, file)} reads process.env`);
      assert.ok(!/GEMINI_API_KEY|GOOGLE_SAFE_BROWSING_API_KEY/.test(source), `${relative(SRC, file)} mentions a secret`);
    }
  });

  it("reads the environment only in the central runtime config (and the default rate limiter's caller)", () => {
    const readers = walk(SRC, (file) => /\.(ts|tsx)$/.test(file))
      .filter((file) => /process\.env/.test(readFileSync(file, "utf8")))
      .map((file) => relative(SRC, file))
      .sort();
    assert.deepEqual(readers, ["lib/scan/config.ts", "lib/scan/runtime-config.ts"]);
  });

  it("does not use NEXT_PUBLIC_ variables for any secret", () => {
    for (const file of walk(SRC, (name) => /\.(ts|tsx)$/.test(name))) {
      assert.ok(!/NEXT_PUBLIC_(GEMINI|GOOGLE|SAFE)/.test(readFileSync(file, "utf8")), relative(SRC, file));
    }
  });
});

describe("Risk Percentage terminology is preserved", () => {
  const sources = walk(SRC, (file) => /\.(ts|tsx)$/.test(file)).map((file) => ({ file: relative(SRC, file), text: readFileSync(file, "utf8") }));

  it("never renames the concept to a Risk Score", () => {
    for (const { file, text } of sources) {
      assert.ok(!/risk\s*score/i.test(text), `${file} says "risk score"`);
      assert.ok(!/riskScore/.test(text), `${file} uses riskScore`);
    }
  });

  it("keeps the 'Risk Percentage' label in the UI and the riskPercentage field in the API contract", () => {
    const card = sources.find((item) => item.file.endsWith("RiskPercentageCard.tsx"));
    assert.match(card?.text ?? "", /Risk Percentage/);
    assert.match(sources.find((item) => item.file.endsWith("lib/scan/schemas.ts"))?.text ?? "", /riskPercentage: z\.number\(\)/);
  });

  it("shows the backend percentage as-is: the gauge renders the value it receives", () => {
    const gauge = sources.find((item) => item.file.endsWith("RiskGauge.tsx"))?.text ?? "";
    assert.match(gauge, /\{hasValue \? `\$\{value\}%`/);
    assert.ok(!/Math\.(round|floor|ceil)\(/.test(gauge), "the UI must not recalculate the percentage");
    const card = sources.find((item) => item.file.endsWith("RiskPercentageCard.tsx"))?.text ?? "";
    assert.match(card, /percentage=\{result\.riskPercentage\}/);
    assert.match(card, /result\.riskPercentage !== null/);
    assert.match(gauge, /percentage !== null && level !== null/);
  });
});

describe("no silent truncation in the input box", () => {
  it("does not use maxLength, which would cut pasted text without telling the user", () => {
    assert.ok(!/maxLength/.test(readFileSync(join(SRC, "components/ui/PromptBox.tsx"), "utf8")));
  });
});

describe("client-side validation (mirrors the server limits)", () => {
  it("validates text length at the exact boundary and never truncates", () => {
    assert.equal(validateTextInput("a".repeat(20_000)), null);
    assert.match(validateTextInput("a".repeat(20_001)) ?? "", /20,001 characters.*maximum is 20,000.*Nothing was cut off/);
    assert.match(validateTextInput("   ") ?? "", /enter a message/);
  });

  it("validates image type and the 5 MB boundary", () => {
    const MB = 1024 * 1024;
    assert.equal(validateImageFile({ size: 5 * MB, type: "image/png" }), null);
    assert.match(validateImageFile({ size: 5 * MB + 1, type: "image/png" }) ?? "", /maximum is 5 MB/);
    assert.match(validateImageFile({ size: 100, type: "image/gif" }) ?? "", /JPEG, PNG and WebP/);
    assert.match(validateImageFile({ size: 100, type: "application/pdf" }) ?? "", /JPEG, PNG and WebP/);
    assert.match(validateImageFile({ size: 0, type: "image/png" }) ?? "", /empty/);
    assert.equal(validateImageFile({ size: 100, type: "" }), null, "an unknown browser type is left for the server to judge");
  });

  it("formats file sizes", () => {
    assert.equal(formatFileSize(2048), "2 KB");
    assert.equal(formatFileSize(5 * 1024 * 1024), "5.0 MB");
  });
});
