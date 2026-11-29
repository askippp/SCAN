import type { ScanResult } from "@/lib/scan/schemas";
import { RiskGauge } from "@/components/result/RiskGauge";
import { SeverityBars } from "@/components/result/SeverityBars";

interface RiskPercentageCardProps {
  result: ScanResult;
}

export function RiskPercentageCard({ result }: RiskPercentageCardProps) {
  return (
    <section
      aria-labelledby="risk-title"
      className="flex flex-col rounded-3xl border-2 border-accent-blue bg-white p-6"
    >
      <h2 id="risk-title" className="text-center text-sm font-semibold text-brand-800">
        Risk Percentage
      </h2>

      <div className="mt-5">
        <RiskGauge percentage={result.riskPercentage} level={result.riskLevel} />
      </div>

      <div className="mt-6">
        {result.riskPercentage !== null ? (
          <SeverityBars breakdown={result.severityBreakdown} />
        ) : (
          <p className="text-center text-xs leading-relaxed text-brand-900/70">
            A Risk Percentage needs verified evidence. Try again with a clearer or more complete input.
          </p>
        )}
      </div>

      <p className="mt-5 text-[10px] leading-relaxed text-brand-900/60">{result.meta.disclaimer}</p>
    </section>
  );
}
