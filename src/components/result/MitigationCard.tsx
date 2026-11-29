import Link from "next/link";
import { ArrowRight } from "lucide-react";

interface MitigationCardProps {
  steps: readonly string[];
}

export function MitigationCard({ steps }: MitigationCardProps) {
  return (
    <section aria-labelledby="mitigation-title" className="rounded-3xl bg-white p-6 sm:p-8">
      <h2 id="mitigation-title" className="text-center text-sm font-semibold text-brand-800">
        Mitigation
      </h2>

      <ol className="mt-5 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-brand-900">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>

      <Link
        href="/education"
        className="mx-auto mt-6 flex w-full max-w-xs items-center justify-center gap-2 rounded-full bg-linear-to-r from-accent-purple to-accent-blue px-6 py-3 text-xs font-semibold text-white transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-900"
      >
        Explore Education
        <ArrowRight className="size-4" aria-hidden="true" />
      </Link>
    </section>
  );
}
