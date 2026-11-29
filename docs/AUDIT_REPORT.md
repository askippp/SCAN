# SCAN audit report

Audited: `scan_2.zip`. Method: read every source file, ran the baseline (`tsc`, ESLint, tests, build,
dev server), then implemented fixes and re-verified. Verification limits: the sandbox has **no internet**, so
calls to Gemini and Google Safe Browsing were never made for real (see "Not verified").

## Baseline (before any change)

| Check | Result |
|---|---|
| TypeScript | passed |
| ESLint | passed |
| Tests | 54 passed (all for code that no route could reach) |
| `POST /api/scan` on a running server | **404**. The project had **no API route at all** |
| Production build | the route table contained only `/` and `/_not-found` |

## Findings

| # | Problem | Location | Severity | Impact | Solution | Status |
|---|---|---|---|---|---|---|
| 1 | No API route exists; frontend calls `/api/scan` | `src/lib/scan-client.ts`, `src/app/api/` (missing) | Critical | The Scan button could never work | Three endpoints on shared handlers, wired to the UI | Fixed |
| 2 | Real API keys inside `.env.local` in shared ZIPs | `.env.local` | Critical | Anyone holding the ZIP can use/bill the keys | Excluded from the deliverable; rotate both keys | Requires External Configuration |
| 3 | `GOOGLE_SAFE_BROWSING_API_KEY` equals `GEMINI_API_KEY` (both Gemini `AQ.` keys) | `.env.local` | High | Safe Browsing answers 401, so it never works | Detected by `check:gemini`; log hint; needs its own Cloud API key | Requires External Configuration |
| 4 | Image detection absent (disabled button, no backend) | `PromptBox.tsx`, no route | High | Required feature missing | Upload UI, `/api/analyze-image`, validation, Gemini multimodal | Fixed |
| 5 | Long text: 5,000-char limit, single request, no chunking or deadline | `schemas.ts`, `gemini-analyzer.ts` | High | Long messages rejected or fail whole | 20,000 chars, overlapping chunks, concurrency limit, total deadline, partial results | Fixed |
| 6 | Pasting into the input silently truncated text (`maxLength`) | `PromptBox.tsx` | High | Analysis of text the user never sent | Removed; explicit message when too long | Fixed |
| 7 | Unverifiable URL reported as "No phishing indicators detected" | `report-builder.ts` | High | Looks safe when it was never checked | "Unable to verify", banner, notice, uncertainty | Fixed |
| 8 | Model config scattered; no model check; `-latest` allowed; `process.env` read in 3 modules | `gemini-analyzer.ts`, `safe-browsing.ts` | Medium | Silent 404s, non-reproducible deploys | `runtime-config.ts`, pinned ID, preflight (`generateContent`), `latest` rejected | Fixed |
| 9 | Retry only for bad JSON; no backoff for 429/503; no deadline; 404/429/503 not distinguished | `gemini-analyzer.ts` | Medium | Needless failures, hung requests | `gemini-client.ts`: retry only temporary errors, backoff, deadline, clear codes | Fixed |
| 10 | Terminology: code and API used `riskScore` / "score" while the UI says Risk Percentage | `schemas.ts`, `risk-scoring.ts`, UI | Medium | Inconsistent contract | `riskPercentage` everywhere; a test forbids "risk score" | Fixed |
| 11 | Evidence: no character positions, no confidence, no conflict handling, no insufficient-evidence state | `evidence-validator.ts` | Medium | Cannot trace quotes; weak claims counted fully | Positions, confidence factors, conflict resolver, `null` percentage | Fixed |
| 12 | URL checks missed encoding tricks, redirect parameters, odd ports; parser silently strips tabs/newlines | `url-analyzer.ts` | Medium | Disguised links pass | New checks; control characters rejected | Fixed |
| 13 | Body size trusted `Content-Length`; rate limiter was an in-memory Map reading forgeable headers | previous route / `rate-limit.ts` | Medium | Memory exhaustion; weak abuse protection | Streaming size limit; `RateLimiter` interface; cost-weighted; limits documented | Fixed (limiter: Requires External Configuration for a hard limit) |
| 14 | `.gitignore` `.env*` also ignored `.env.example`, which was empty | `.gitignore`, `.env.example` | Medium | New developers have no template | `!.env.example`; complete placeholder file | Fixed |
| 15 | No tests for routes, chunking, images, URL tricks, config | `tests/` | Medium | Regressions undetected | 161 tests | Fixed |
| 16 | No security headers | `next.config.ts` | Low | Clickjacking, MIME sniffing | nosniff, DENY, Referrer, Permissions-Policy, no `X-Powered-By` | Fixed |
| 17 | No Content-Security-Policy | `next.config.ts` | Low | Less defence against XSS | Needs nonces and browser testing | Not Fixed |
| 18 | No authentication; anyone can spend the Gemini quota | API | Medium | Cost abuse | Needs a product decision (login, quota, CAPTCHA) | Not Fixed |
| 19 | Image quotes cannot be verified against pixels | `scan-service.ts` | Medium | A mis-transcribed image can produce a wrong quote | Documented, labeled in the UI; add an independent OCR to close it | Not Fixed |
| 20 | `firebase`, `firebase-admin` are installed but never imported | `package.json` | Low | Extra attack surface, install size | Not removed (needs your decision and a lockfile update) | Not Fixed |
| 21 | `EducationSection`, `EmergencySection`, `FooterSection` are empty; `/education`, `/emergency` 404 | `src/components/sections`, nav | Low | Dead links | Out of scope | Not Fixed |
| 22 | `next build` needs internet for Google Fonts | `layout.tsx` | Low | Offline/CI builds fail | Self-host with `next/font/local` if needed | Not Fixed |
| 23 | Safe Browsing Lookup API v4 is meant for non-commercial use | `safe-browsing.ts` | Info | Licensing | Consider Web Risk API for commercial use | Not Fixed |

## Not verified (could not be run here)

- Any real call to Gemini (including whether the `AQ.` key format works with `@google/genai` and whether
  `gemini-3.8-flash` is available to that key) and to Safe Browsing. Run `npm run check:gemini`.
- Real-world quality of the AI analysis on Indonesian messages and screenshots. Needs the benchmark.
- Browser behaviour with real latency and large uploads beyond what was simulated.

## Test results (actually executed)

| Test | Status | Notes |
|---|---|---|
| TypeScript (`tsc --noEmit`) | Passed | `src` and `tests` |
| ESLint | Passed | 0 errors, 0 warnings |
| Unit + integration tests (`npm test`) | Passed | 161 tests in 38 suites, 0 failed |
| Production build | Passed* | Routes: `/`, `/_not-found`, `ƒ /api/analyze`, `ƒ /api/analyze-image`, `ƒ /api/check-url`. *Offline, Google Fonts could not be fetched, so the build was run on a temporary copy where only `layout.tsx` used `next/font/local`; the project itself is unchanged |
| Endpoint tests on the **production server** (curl) | Passed | Validation (400/413/415/429), URL path with Safe Browsing unreachable, multipart image parsing in the Next runtime, clean 502 when Gemini is unreachable, security headers, no key in responses or server log |
| Browser UI tests (Playwright, 50 checks) | Passed | Every UI state, endpoint routing, multipart upload, client validation, error kinds, stop button, mobile layout. The backend responses were produced by the real pipeline with fake AI/Safe Browsing, intercepted at the network layer |
| Real Gemini / Safe Browsing calls | **Not Run** | No network or valid credentials in the sandbox |

Tests per file: api-handlers 21, architecture 12, chunker 11, evaluation 6, evidence-validator 15,
gemini-client 18, image-validator 8, pipelines 32, risk-scoring 20, url-and-classifier 18.
