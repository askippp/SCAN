import type { ScanResult } from "@/lib/scan/schemas";
import { MitigationCard } from "@/components/result/MitigationCard";
import { ReasonExplanationCard } from "@/components/result/ReasonExplanationCard";
import { ResultBanner } from "@/components/result/ResultBanner";
import { RiskPercentageCard } from "@/components/result/RiskPercentageCard";

interface ResultViewProps {
  result: ScanResult;
}

/** Renders a scan result exactly as returned by the backend. */
export function ResultView({ result }: ResultViewProps) {
  return (
    <div className="space-y-4">
      <ResultBanner result={result} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
        <ReasonExplanationCard result={result} />
        <RiskPercentageCard result={result} />
        <div className="lg:col-span-2">
          <MitigationCard steps={result.mitigation} />
        </div>
      </div>
    </div>
  );
}
