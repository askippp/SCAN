# Security notes

## What is protected, and how

| Risk | Control | Where |
|---|---|---|
| API keys exposed to the browser | Keys are read only in `runtime-config.ts` (server). A test traces everything the browser can import and fails if it reaches server modules, `process.env`, or a secret name. Never use `NEXT_PUBLIC_` for a secret. | `tests/scan/architecture.test.ts` |
| Keys in logs or responses | All server logging goes through `logServerError()`, which redacts key patterns and the configured keys; user input is never logged. Tests assert no key appears in any response or log. | `logging.ts` |
| Server-side request forgery (SSRF) | The backend **never opens a user-supplied URL**. A URL is only sent, as data, to Google Safe Browsing. A test proves that every network call goes to `safebrowsing.googleapis.com`, including for `169.254.169.254`, private IPs and `[::1]`. | `tests/scan/pipelines.test.ts` |
| Malicious or disguised URLs | Control characters and whitespace are rejected (a URL parser silently strips them); only `http`/`https`; length limit; no credentials-in-URL, encoded-host, redirect, port or look-alike tricks go unflagged. | `url-analyzer.ts` |
| Malicious uploads | Size limit; type decided from the **file signature**, never the filename or browser type; a contradicting declared type is rejected; truncated/damaged PNG/WebP and implausible dimensions are rejected; only JPEG/PNG/WebP. Images are not stored. | `image-validator.ts` |
| Oversized requests | The body is read as a stream and abandoned as soon as it exceeds the limit, even without `Content-Length`. | `api-handlers.ts` |
| Resource exhaustion | Input limit (20,000 characters), chunk concurrency limit, per-request timeout, **total deadline**, bounded retries, rate limit weighted by cost. | `runtime-config.ts`, `gemini-analyzer.ts` |
| Prompt injection | The user's text sits between random per-request markers and is declared untrusted data. The AI cannot return a score, and its output is validated: quotes that are not in the input are discarded. | `gemini-analyzer.ts`, `evidence-validator.ts` |
| Error information leakage | Internal errors become a generic message; provider messages reach the server log only (redacted). | `api-handlers.ts` |
| Browser hardening | `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`; `X-Powered-By` removed; API responses are `no-store`. | `next.config.ts` |
| Moving model behind your back | `GEMINI_MODEL` must be a pinned ID; `-latest` aliases are rejected at startup of a request. | `runtime-config.ts` |

## Known limitations (read these)

1. **Rate limiting is best effort.** The built-in limiter keeps counters **in memory of one server
   instance**. On serverless or multi-instance hosting each instance counts separately and counters reset
   on cold start, so it only slows bursts. It also trusts `x-real-ip` / `x-forwarded-for`, which a client can
   forge unless a trusted proxy sets them. For a real limit, implement `RateLimiter` (`src/lib/rate-limit.ts`)
   on a shared store (Redis, Upstash, a database) and pass it to the handlers, or use your hosting provider's
   WAF / rate limiting. There is no authentication, so anyone who can reach the site can spend your Gemini quota.
2. **No Content-Security-Policy yet.** A strict CSP needs nonces with Next.js and testing in a browser.
3. **Image evidence cannot be independently verified.** The quotes come from the AI's own transcription of
   the image. The validator checks they exist in that transcription, but not that the transcription matches the
   pixels. An independent OCR (for example Google Cloud Vision) would close this gap.
4. **Image validation is header-level.** A file with a valid header but corrupt pixel data can pass; Gemini
   will then report it as unreadable. QR codes in images are not decoded.
5. **Semantic mistakes by the AI are not catchable by code.** The validator proves a quote exists and fits a
   category by keywords; it cannot prove the AI understood the context. Confidence, the uncertain badge and
   the conflict rule reduce the effect; benchmarking measures it.
6. **Privacy.** The text or image a user submits is sent to Google (Gemini) for analysis, and URLs are sent
   to Google Safe Browsing. Nothing is stored by this application, but you should tell users and check Google's
   terms for the key type you use.
7. **Safe Browsing Lookup API v4** is intended for non-commercial use; for commercial use consider the Web
   Risk API.

## Secrets hygiene

- `.env.local` is git-ignored; `.env.example` (placeholders only) is tracked.
- **Never put `.env.local` in a ZIP you share.** If a real key has ever been shared (in a ZIP, a chat, a
  screenshot, a repository), treat it as exposed and **rotate it**.
- `GOOGLE_SAFE_BROWSING_API_KEY` must be a different credential from `GEMINI_API_KEY`.
- Restrict the Safe Browsing key to the Safe Browsing API in Google Cloud Console.
- `npm run check:gemini` verifies both keys without printing them.
