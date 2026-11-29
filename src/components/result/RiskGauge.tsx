import { useId } from "react";
import { RISK_LEVEL_LABELS } from "@/constants/risk";
import type { RiskLevel } from "@/lib/scan/schemas";

interface RiskGaugeProps {
  /** Risk Percentage 0-100, or null when there is not enough evidence. */
  percentage: number | null;
  level: RiskLevel | null;
}

const SIZE = 200;
const STROKE = 18;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function RiskGauge({ percentage, level }: RiskGaugeProps) {
  const hasValue = percentage !== null && level !== null;
  const value = percentage ?? 0;
  const gradientId = `gauge-${useId().replace(/:/g, "")}`;
  const offset = CIRCUMFERENCE * (1 - value / 100);

  return (
    <div
      role="img"
      aria-label={
        hasValue
          ? `Risk Percentage ${value} out of 100, ${RISK_LEVEL_LABELS[level]}`
          : "Risk Percentage not available: not enough evidence"
      }
      className="relative mx-auto size-48 sm:size-52"
    >
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="size-full -rotate-90" aria-hidden="true">
        <defs>
          {/* The SVG is rotated -90deg, so this "horizontal" gradient runs top to bottom on screen. */}
          <linearGradient id={gradientId} x1="1" y1="0" x2="0" y2="0">
            <stop offset="0%" stopColor="#3f8de0" />
            <stop offset="100%" stopColor="#8a6fe3" />
          </linearGradient>
        </defs>
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RADIUS}
          fill="none"
          stroke="#dce6f7"
          strokeWidth={STROKE}
        />
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RADIUS}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth={STROKE}
          strokeLinecap={hasValue && value > 0 ? "round" : "butt"}
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={offset}
          className="transition-[stroke-dashoffset] duration-700"
        />
      </svg>

      <div aria-hidden="true" className="absolute inset-0 flex flex-col items-center justify-center">
        <p className="text-4xl font-semibold text-brand-900">{hasValue ? `${value}%` : "N/A"}</p>
        <p className="mt-1 text-xs text-brand-900">{hasValue ? RISK_LEVEL_LABELS[level] : "Not enough evidence"}</p>
      </div>
    </div>
  );
}
