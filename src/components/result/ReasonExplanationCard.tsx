import type { ScanResult } from "@/lib/scan/schemas";
import { SAFE_BROWSING_LABELS } from "@/constants/risk";
import { ShareButton } from "@/components/result/ShareButton";

interface ReasonExplanationCardProps {
  result: ScanResult;
}

export function ReasonExplanationCard({ result }: ReasonExplanationCardProps) {
  const { classification, summary, indicators, notices } = result;
  const reputation = result.meta.safeBrowsing === "not_applicable" ? null : SAFE_BROWSING_LABELS[result.meta.safeBrowsing];

  return (
    <div className="relative lg:min-h-[28rem]">
      <section
        aria-labelledby="reason-title"
        className="flex flex-col overflow-hidden rounded-3xl bg-white max-lg:max-h-[32rem] lg:absolute lg:inset-0"
      >
        <h2
          id="reason-title"
          className="shrink-0 px-6 pt-6 text-center text-sm font-semibold text-brand-800 sm:px-8 sm:pt-8"
        >
          Reason Explanation
        </h2>

        <div
          role="region"
          aria-label="Reason explanation details"
          tabIndex={0}
          className="mt-6 min-h-0 flex-1 overflow-y-auto px-6 pb-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-blue sm:px-8"
        >
          <p className="text-xs text-brand-900">
            <strong className="font-semibold">Classification</strong>: {classification}
          </p>
          <p className="mt-3 text-xs leading-relaxed text-brand-900/80">{summary}</p>
          {reputation && (
            <p className="mt-2 text-xs text-brand-900">
              <strong className="font-semibold">Google Safe Browsing</strong>: {reputation}
            </p>
          )}

          {indicators.length > 0 && (
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[20rem] border-collapse text-left text-xs text-brand-900">
                <thead>
                  <tr>
                    <th
                      scope="col"
                      className="w-2/5 border-b border-brand-900/30 py-2 pr-3 font-semibold"
                    >
                      Indicator
                    </th>
                    <th
                      scope="col"
                      className="border-b border-brand-900/30 py-2 font-semibold"
                    >
                      Analysis
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {indicators.map((indicator, index) => (
                    <tr
                      key={`${indicator.category}-${index}`}
                      className="border-b border-brand-900/20 align-top"
                    >
                      <td className="py-2.5 pr-3 font-medium">
                        {indicator.label}
                        {indicator.quality === "uncertain" && (
                          <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                            Uncertain
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 leading-relaxed">
                        <p>{indicator.explanation}</p>
                        {indicator.evidence && (
                          <blockquote className="mt-1.5 break-words border-l-2 border-accent-purple pl-2 italic text-brand-900/70">
                            &ldquo;{indicator.evidence}&rdquo;
                          </blockquote>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {notices.length > 0 && (
            <ul className="mt-4 space-y-1 text-[11px] leading-relaxed text-brand-900/60">
              {notices.map((notice) => (
                <li key={notice}>{notice}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex shrink-0 justify-end px-5 pb-5 pt-2">
          <ShareButton result={result} />
        </div>
      </section>
    </div>
  );
}