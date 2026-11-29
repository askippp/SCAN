# Risk Percentage: how it is calculated

The **Risk Percentage** is an integer from 0 to 100 shown on the result page. It is computed by the
backend, with fixed rules, from indicators that have been **verified**. Gemini never chooses it: the
AI only reports red flags and quotes, and is not even given a field in which to put a number.

> It is an indicator-based estimate, **not** a calibrated probability that something is phishing.
> Do not describe it as "a 97% chance of phishing". See "Why it is not a probability" below.

## Pipeline

1. **AI / URL checks produce candidate indicators.** Gemini reports red flags with an exact quote and a
   confidence (`high` / `medium` / `low`). Deterministic code adds URL indicators and Google Safe Browsing
   results.
2. **Evidence validation** (`evidence-validator.ts`). An AI indicator is kept only if its quote really
   exists in the user's text (or in the text transcribed from an image) and fits its category. Anything else
   is discarded and cannot influence the percentage.
3. **Conflict resolution** (`conflict-resolver.ts`). If the AI calls a link suspicious but every link in
   its evidence points to a known official domain (and Safe Browsing lists nothing), the AI claim is set aside
   and the user is told. A Safe Browsing threat is never set aside.
4. **Scoring** (`risk-scoring.ts`), with the rules below.
5. **Report** (`report-builder.ts`) turns the numbers into classification, summary, mitigation and notices.

## Rules

1. Every indicator category has a **fixed weight** (table below).
2. An **AI** indicator is multiplied by a **confidence factor**: high x1.0, medium x0.85, low x0.5
   (`confidenceFactors` in `config.ts`). Deterministic indicators (URL checks, Safe Browsing) always count in full.
   An indicator reported with low confidence is shown to the user as "Uncertain".
3. A category counts **once**, however many times it is reported (no duplicate counting).
4. Categories that describe the same underlying behaviour share a **group**. Inside a group the strongest
   indicator counts fully, the others count x0.5 (`secondaryWeightFactor`), and the group total is capped.
5. The group totals are summed, rounded and clamped to 0..100.
6. The level comes from thresholds: **Low** below 35, **Medium** from 35, **High** from 70
   (`thresholds`, overridable with `RISK_THRESHOLD_MEDIUM` / `RISK_THRESHOLD_HIGH`).

### Group caps (maximum points a group can add)

| Group | Cap |
|---|---|
| data_request | 40 |
| impersonation | 30 |
| pressure | 25 |
| link | 80 |
| other | 10 |

### Indicator weights

| Category id | Label | Group | Weight |
|---|---|---|---|
| `credential_request` | OTP / credential request | data_request | 35 |
| `sensitive_info_request` | Sensitive information request | data_request | 25 |
| `lookalike_domain` | Look-alike domain | impersonation | 25 |
| `impersonation` | Identity impersonation | impersonation | 20 |
| `safe_browsing_match` | Flagged by Google Safe Browsing | link | 75 |
| `ip_address_host` | IP address instead of a domain | link | 20 |
| `punycode_domain` | Internationalised (punycode) domain | link | 20 |
| `credentials_in_url` | Credentials embedded in URL | link | 20 |
| `suspicious_link` | Suspicious link | link | 15 |
| `redirect_parameter` | Redirect to another site | link | 12 |
| `excessive_subdomains` | Excessive subdomains | link | 10 |
| `suspicious_tld` | Frequently abused domain ending | link | 10 |
| `url_shortener` | Shortened link | link | 10 |
| `unusual_encoding` | Unusual URL encoding | link | 10 |
| `sensitive_keywords_in_url` | Sensitive keywords in URL | link | 8 |
| `nonstandard_port` | Unusual port number | link | 8 |
| `insecure_protocol` | Unencrypted connection (HTTP) | link | 5 |
| `other_social_engineering` | Other social-engineering technique | other | 8 |
| `threat_consequence` | Threat of consequences | pressure | 15 |
| `urgency` | Urgency / time pressure | pressure | 12 |
| `psychological_manipulation` | Psychological manipulation | pressure | 10 |

*This table is generated from `src/lib/scan/indicators.ts`. If you change a weight there, update this file
and bump `version` in `config.ts`.*

### Worked examples (computed by the real engine)

| Indicators | Risk Percentage | Level |
|---|---|---|
| OTP request + impersonation + urgency | 67% | medium |
| …plus a threat of blocking | 76% | high |
| Urgency, threat and manipulation together (related, capped) | 25% | low |

An OTP request reported with confidence high / medium / low gives 35 / 30 / 18%.

## What happens when information is missing or uncertain

| Situation | Behaviour |
|---|---|
| Not enough text, or an unreadable image | **No percentage.** Status `insufficient_evidence`, the gauge shows "N/A". Never presented as safe. |
| Part of a long message failed to analyse | Status `partial`. The percentage covers the analysed parts, the failed character ranges are listed, uncertainty is `high`. |
| Image only partly legible | Status `partial`, uncertainty raised, notice shown. |
| Safe Browsing unreachable | The URL is **not** declared safe: classification "Unable to verify", notice shown, uncertainty raised. |
| Safe Browsing lists the URL | `safe_browsing_match` (weight 75): High on its own. |
| Safe Browsing finds nothing | "No known threat detected" (never "Safe"). A new phishing site may not be listed yet. |
| Most AI findings rejected as unverifiable | Uncertainty raised, number of discarded findings shown to the user. |

`analysis.uncertainty` (`low` / `medium` / `high`) is derived in `assessUncertainty()`: reputation check
missing 1 point, failed chunks 2, more than half of AI findings rejected 1, only low-confidence findings 1,
partly legible image 1. 0 points is low, 1 is medium, 2 or more is high.

## Why it is not a probability

The weights and thresholds are expert-chosen starting values. Nobody has measured how often a message that
scores 80 is really phishing. Calling it a probability would require a labeled, representative dataset and
**calibration**: fitting a mapping from score to observed frequency, and checking it on held-out data with a
reliability diagram, the Brier score and expected calibration error. `benchmark/README.md` describes the data
and procedure. Until then the interface says "Risk Percentage" and carries the disclaimer in
`PERCENTAGE_DISCLAIMER`.

## Changing the rules safely

- Weights, groups, caps and thresholds are centralised in `indicators.ts` and `config.ts`.
- `tests/scan/risk-scoring.test.ts` contains a regression guard that fails if an existing weight or the
  default thresholds change by accident, so changing them is a deliberate act.
- When you change anything, bump `version` in `config.ts`; it is returned as `meta.scoringVersion`.
