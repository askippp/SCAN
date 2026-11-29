import type { Confidence, IndicatorCategory, IndicatorSource } from "./schemas.ts";

export interface EvidencePosition {
  /** UTF-16 offset of the first character of the evidence in the original text. */
  start: number;
  /** UTF-16 offset just after the last character of the evidence. */
  end: number;
}

/** An indicator that is ready to be scored (already verified by the server). */
export interface IndicatorFinding {
  category: IndicatorCategory;
  source: IndicatorSource;
  /** Text from the user's input that supports the indicator, if any. */
  evidence: string | null;
  explanation: string;
  /** How sure the AI was. Null for deterministic (non-AI) indicators. */
  confidence?: Confidence | null;
  /** Where the evidence sits in the original message (text scans only). */
  position?: EvidencePosition | null;
}
