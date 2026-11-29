/**
 * Connectivity check for the two external services. Run it after filling in
 * .env.local:   npm run check:gemini
 *
 * It prints which step fails and why, and NEVER prints a key.
 */
import { GoogleGenAI } from "@google/genai";
import { redactSecrets } from "../src/lib/scan/logging.ts";
import { loadRuntimeConfig } from "../src/lib/scan/runtime-config.ts";
import { createSafeBrowsingChecker } from "../src/lib/scan/safe-browsing.ts";

const config = loadRuntimeConfig();
const secrets = [config.gemini.apiKey, config.safeBrowsing.apiKey];
const failures: string[] = [];

const line = (ok: boolean | null, text: string): void => console.log(`${ok === null ? "[ -- ]" : ok ? "[ OK ]" : "[FAIL]"} ${text}`);

console.log(`Model            : ${config.gemini.model}`);
console.log(`Gemini key set   : ${config.gemini.apiKey ? "yes" : "NO"}`);
console.log(`Safe Browsing key: ${config.safeBrowsing.apiKey ? "yes" : "NO"}`);
if (config.gemini.apiKey && config.gemini.apiKey === config.safeBrowsing.apiKey) {
  line(false, "GOOGLE_SAFE_BROWSING_API_KEY is identical to GEMINI_API_KEY. Safe Browsing needs its own Google Cloud API key.");
  failures.push("same key");
}
console.log("");

if (!config.gemini.apiKey) {
  line(false, "GEMINI_API_KEY is missing");
  failures.push("gemini key");
} else {
  const ai = new GoogleGenAI({ apiKey: config.gemini.apiKey });
  try {
    const info = await ai.models.get({ model: config.gemini.model });
    const actions = info.supportedActions ?? [];
    const supported = actions.length === 0 || actions.includes("generateContent");
    line(supported, `Model exists. supportedActions: ${actions.join(", ") || "(not reported)"}`);
    if (!supported) failures.push("generateContent not supported");
  } catch (error) {
    line(false, `models.get failed: ${redactSecrets(error instanceof Error ? error.message : String(error), secrets)}`);
    failures.push("models.get");
  }

  try {
    const response = await ai.models.generateContent({
      model: config.gemini.model,
      contents: 'Reply with the JSON object {"ok": true}',
      config: { responseMimeType: "application/json" },
    });
    line(true, `generateContent works. Reply: ${redactSecrets(response.text ?? "(empty)", secrets).slice(0, 80)}`);
  } catch (error) {
    line(false, `generateContent failed: ${redactSecrets(error instanceof Error ? error.message : String(error), secrets)}`);
    failures.push("generateContent");
  }
}

console.log("");
if (!config.safeBrowsing.apiKey) {
  line(false, "GOOGLE_SAFE_BROWSING_API_KEY is missing");
  failures.push("safe browsing key");
} else {
  // Google's documented test page: it is always listed as a social-engineering URL.
  const testUrl = "https://testsafebrowsing.appspot.com/s/phishing.html";
  const result = await createSafeBrowsingChecker({ apiKey: config.safeBrowsing.apiKey, timeoutMs: config.safeBrowsing.timeoutMs })([testUrl]);
  if (result.status === "flagged") line(true, "Safe Browsing works (the test URL was reported as a threat).");
  else if (result.status === "clear") line(null, "Safe Browsing answered, but the test URL was not listed. The key works; retry later.");
  else {
    line(false, "Safe Browsing could not be used. See the [scan:safe-browsing] line above for Google's reason.");
    failures.push("safe browsing");
  }
}

console.log("");
console.log(failures.length === 0 ? "All checks passed." : `${failures.length} problem(s): ${failures.join(", ")}`);
process.exitCode = failures.length === 0 ? 0 : 1;
