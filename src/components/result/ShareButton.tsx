"use client";

import { useEffect, useRef, useState } from "react";
import { Share2 } from "lucide-react";
import { buildShareText } from "@/lib/share-text";
import type { ScanResult } from "@/lib/scan/schemas";
import { cn } from "@/lib/cn";

interface ShareButtonProps {
  result: ScanResult;
  className?: string;
}

export function ShareButton({ result, className }: ShareButtonProps) {
  const [feedback, setFeedback] = useState<string | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  const showFeedback = (message: string) => {
    setFeedback(message);
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => setFeedback(null), 2000);
  };

  const handleShare = async () => {
    const text = buildShareText(result);
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "SCAN result", text });
        return;
      }
      await navigator.clipboard.writeText(text);
      showFeedback("Copied to clipboard");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      showFeedback("Couldn't share");
    }
  };

  return (
    <div className={cn("flex items-center gap-2", className)}>
      <span role="status" aria-live="polite" className="text-[11px] text-brand-900/70">
        {feedback}
      </span>
      <button
        type="button"
        onClick={handleShare}
        aria-label="Share this result"
        className="flex size-10 items-center justify-center rounded-full bg-accent-purple text-white transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-900"
      >
        <Share2 className="size-4" />
      </button>
    </div>
  );
}
