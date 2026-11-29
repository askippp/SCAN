import { RISK_LEVEL_LABELS, SEVERITY_ORDER } from "@/constants/risk";
import type { ScanResult } from "@/lib/scan/schemas";

interface SeverityBarsProps {
  breakdown: ScanResult["severityBreakdown"];
}

export function SeverityBars({ breakdown }: SeverityBarsProps) {
  return (
    <div className="space-y-4">
      {SEVERITY_ORDER.map((tier) => {
        const { count, share } = breakdown[tier];
        const percent = count > 0 ? Math.max(share * 100, 4) : 0;

        return (
          <div key={tier}>
            <p className="text-[11px] font-semibold text-brand-900">
              {RISK_LEVEL_LABELS[tier]}
              <span className="font-normal text-brand-900/60">
                {" "}
                &middot; {count} {count === 1 ? "indicator" : "indicators"}
              </span>
            </p>
            <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-[#dce6f7]">
              <div
                className="h-full rounded-full bg-linear-to-r from-accent-purple to-accent-blue transition-[width] duration-700"
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
