# SCAN: Scam Checking and Awareness Navigator

Explainable phishing detection for **text**, **URLs** and **images**, built with Next.js (App Router),
TypeScript, Tailwind CSS, Google Gemini (`@google/genai`), Google Safe Browsing and Zod.

Phone-number detection is intentionally **not** part of this project.

## How it works

```
Browser ── POST /api/analyze        { text }        ┐
        ├─ POST /api/check-url      { url }         ├─ shared pipeline:
        └─ POST /api/analyze-image  multipart image ┘
   AI / URL checks → evidence validation → conflict resolution
   → Risk Percentage (deterministic) → explainable result (JSON)
```

- **Gemini finds red flags and quotes evidence. It never decides the Risk Percentage.**
- The backend verifies every quote exists in the input, then calculates the **Risk Percentage** with fixed,
  documented rules: [`docs/RISK_PERCENTAGE.md`](docs/RISK_PERCENTAGE.md).
- Long messages (up to 20,000 characters) are analysed in overlapping chunks. Nothing is silently cut off.
- A URL that cannot be checked is "Unable to verify", never "safe".

## Setup

```bash
npm install
cp .env.example .env.local     # then fill in your own keys
npm run check:gemini           # verifies the model and both keys (prints no secrets)
npm run dev
```

Two **different** credentials are needed: a Gemini key and a Google Cloud API key with the Safe Browsing API
enabled. All settings are documented in [`.env.example`](.env.example).

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` / `build` / `start` | Next.js |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm test` | Unit and integration tests (Node 22.18+, no extra dependencies) |
| `npm run check:gemini` | Live check of the Gemini model and Safe Browsing key |
| `npm run benchmark` | Evaluate a labeled dataset: see [`benchmark/README.md`](benchmark/README.md) |

## Structure

```
src/app/api/{analyze,check-url,analyze-image}/route.ts   thin routes
src/lib/scan/
  runtime-config.ts   all environment settings, validated in one place
  api-handlers.ts     HTTP layer: limits, content types, errors, rate limit
  scan-service.ts     the three pipelines (text, URL, image)
  gemini-client.ts    transport: timeouts, retries, model preflight, error mapping
  gemini-analyzer.ts  text analysis with chunking
  image-analyzer.ts   multimodal image analysis
  image-validator.ts  signature / size / readability checks
  chunker.ts          overlapping chunks with exact character offsets
  evidence-validator  quotes must exist in the input
  conflict-resolver   AI claims vs deterministic facts
  risk-scoring.ts     Risk Percentage engine (weights in indicators.ts, rules in config.ts)
  url-analyzer.ts, safe-browsing.ts, report-builder.ts, schemas.ts (shared Zod types)
src/lib/{scan-client,input-validation,rate-limit,share-text}.ts
src/components/        UI (result cards, PromptBox, AgentPanel)
tests/scan/            tests · docs/ · benchmark/ · scripts/
```

## Documentation

- [`docs/RISK_PERCENTAGE.md`](docs/RISK_PERCENTAGE.md): weights, thresholds, rules, why it is not a probability
- [`docs/SECURITY.md`](docs/SECURITY.md): controls and **known limitations**
- [`docs/AUDIT_REPORT.md`](docs/AUDIT_REPORT.md): findings, changes and test results
- [`benchmark/README.md`](benchmark/README.md): evaluation plan and calibration requirements

## Notes

- `next build` fetches Google Fonts (Poppins). Offline, self-host the font with `next/font/local`.
- Never share `.env.local`. If a key was ever shared, rotate it.
