# Benchmark and evaluation

This folder is the **structure** for measuring SCAN's detection quality. It contains **no results**: no
labeled dataset exists in the project yet, and results must never be invented.

## What you need (not yet available)

A set of samples labeled by humans as `phishing` or `legitimate`, for each input type:

| Type | What to collect |
|---|---|
| Text | Legitimate Indonesian messages (bank notices, couriers, OTP warnings, everyday chat) and phishing messages (SMS, WhatsApp, e-mail). Include **hard legitimate cases** that mention OTP, links, urgency, and long messages. |
| URL | Legitimate URLs (including official bank and government domains) and phishing / malicious URLs (use a current, public feed and verify them yourself). |
| Image | Legitimate screenshots (receipts, notifications, chats) and phishing screenshots, including blurry and partial ones. |

Guidelines: sample real traffic where you may; split by **time** (do not test on data older than what you
tuned on); keep at least a few hundred samples per type before drawing conclusions; keep a **separate test
set** that you do not use when tuning weights or prompts; record where each sample came from; never put
real personal data in a shared dataset.

## Dataset format

Put one or more `*.jsonl` files in `benchmark/dataset/` (git-ignored). One JSON object per line:

```json
{"id": "txt-0001", "type": "text", "label": "phishing", "input": "<the message>", "source": "whatsapp-forward"}
{"id": "url-0001", "type": "url", "label": "legitimate", "input": "https://example.com/path"}
{"id": "img-0001", "type": "image", "label": "phishing", "imagePath": "images/img-0001.png"}
```

`imagePath` is relative to `benchmark/dataset/`.

## Running it

```bash
npm run benchmark -- --positive medium   # "Medium or High counts as phishing" (default)
npm run benchmark -- --positive high     # only "High" counts as phishing
```

It runs the **real** pipeline (needs valid keys and network), then writes `benchmark/results/<time>.json`
and `.md`. With an empty dataset it only says so. The metric code (`src/lib/scan/evaluation.ts`) is
unit-tested on synthetic numbers; the runner itself has not been run against real data.

## Metrics, and why they matter

|  | Predicted phishing | Predicted legitimate |
|---|---|---|
| **Actually phishing** | TP | FN (missed scam) |
| **Actually legitimate** | FP (false alarm) | TN |

| Metric | Formula | Why it matters for SCAN |
|---|---|---|
| Accuracy | (TP+TN) / all | Easy to read but misleading when scams are rare: "always legitimate" can look accurate. |
| Precision | TP / (TP+FP) | When SCAN warns, how often is it right? Low precision teaches users to ignore warnings. |
| Recall | TP / (TP+FN) | How many scams are caught? A miss tells a victim a scam is fine. |
| F1 | harmonic mean of precision and recall | One balanced number when both matter. |
| False Positive Rate | FP / (FP+TN) | How often legitimate messages (a real bank notice) are flagged. Harms trust and can cause real damage. |
| False Negative Rate | FN / (FN+TP) | Equals 1 - recall: the share of scams that slip through. |

Both error types hurt: a **false negative** can cost someone their money, a **false positive** makes users
distrust the tool or panic over a genuine notice. Report both, per input type, and look at the actual errors.

**Abstentions.** When SCAN says "insufficient evidence", "Unable to verify" or "Inconclusive", the sample is
counted as `abstain`, excluded from the matrix, and reported as `Abstained` and `coverage`. A system can look
perfect by refusing to answer, so always read accuracy together with coverage.

## Before calling the percentage a probability

To say "a Risk Percentage of 80 means roughly an 80% chance of phishing" you need all of:

1. A **representative** labeled dataset (the real mix of messages your users see, not a balanced toy set).
2. A **held-out** test split that was not used for tuning.
3. **Calibration**: fit a monotonic mapping (isotonic regression or Platt scaling) from percentage to observed
   frequency on one split, then measure on another.
4. **Calibration metrics**: a reliability diagram, Brier score and expected calibration error, per input type.
5. **Re-validation** whenever weights, prompts or the model change, and periodically as scams evolve.

Until then, present it only as a relative, explainable indicator.
