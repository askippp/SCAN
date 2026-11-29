import type { ScanResult } from "@/lib/scan/schemas";
import { cn } from "@/lib/cn";

interface Banner {
  tone: "danger" | "warning" | "neutral";
  title: string;
  body: string;
}

const TONE_STYLES: Record<Banner["tone"], string> = {
  danger: "border-red-500 bg-red-50 text-red-900",
  warning: "border-amber-500 bg-amber-50 text-amber-900",
  neutral: "border-accent-blue bg-sky-50 text-brand-900",
};

/** Picks the single most important status message for a result, or none. */
export function pickBanner(result: ScanResult): Banner | null {
  if (result.analysisStatus === "unavailable") {
    return {
      tone: "warning",
      title: "Analysis unavailable",
      body: "The available checks could not be completed. This is not a sign that the content is safe.",
    };
  }
  if (result.analysisStatus === "insufficient_evidence") {
    return {
      tone: "neutral",
      title: "Not enough evidence",
      body: "There is too little verified information to calculate a Risk Percentage. This is not a sign that the content is safe.",
    };
  }
  if (result.riskLevel === "high" && result.analysisStatus === "partial") {
    return {
      tone: "danger",
      title: "High-risk result — partial analysis",
      body: "Verified evidence indicates a high risk, but at least one relevant check could not be completed.",
    };
  }
  if (result.riskLevel === "high") {
    return {
      tone: "danger",
      title: "High-risk result",
      body: "Do not click any links, reply, or share any information until you have verified this through an official channel.",
    };
  }
  if (result.meta.safeBrowsing === "unavailable" && result.inputType !== "text") {
    return {
      tone: "warning",
      title: "Unable to verify this link",
      body: "Google Safe Browsing could not be reached. Do not treat this link as safe.",
    };
  }
  if (result.analysisStatus === "partial") {
    return {
      tone: "warning",
      title: "Partial analysis",
      body: "Some parts of your input could not be analyzed, so this result may be incomplete.",
    };
  }
  return null;
}

export function ResultBanner({ result }: { result: ScanResult }) {
  const banner = pickBanner(result);
  if (!banner) return null;

  return (
    <div
      role={banner.tone === "danger" ? "alert" : "status"}
      className={cn("rounded-2xl border-l-4 px-5 py-3 text-xs leading-relaxed", TONE_STYLES[banner.tone])}
    >
      <strong className="font-semibold">{banner.title}.</strong> {banner.body}
    </div>
  );
}
