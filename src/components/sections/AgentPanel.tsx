"use client";

import { useEffect, useRef, useState } from "react";
import { RotateCcw, Sparkle } from "lucide-react";
import { ResultView } from "@/components/result/ResultView";
import { PromptBox } from "@/components/ui/PromptBox";
import { DEFAULT_LIMITS } from "@/lib/scan/limits";
import type { ScanResult } from "@/lib/scan/schemas";
import { ScanClientError, submitScan, type ScanErrorKind, type ScanSubmission } from "@/lib/scan-client";

type ScanState =
    | { status: "idle" }
    | { status: "uploading"; progress: number }
    | { status: "analyzing"; longText: boolean }
    | { status: "success"; result: ScanResult }
    | { status: "error"; kind: ScanErrorKind; message: string };

const GENERIC_ERROR = "Something went wrong while scanning. Please try again.";

function statusLabelFor(state: ScanState): string | undefined {
    if (state.status === "uploading") return `Uploading image... ${state.progress}%`;
    if (state.status === "analyzing") {
        return state.longText ? "Processing long text. This can take up to a minute..." : "Analyzing";
    }
    return undefined;
}

export function AgentPanel() {
    const [state, setState] = useState<ScanState>({ status: "idle" });
    const abortRef = useRef<AbortController | null>(null);
    const resultRef = useRef<HTMLDivElement>(null);

    const isSuccess = state.status === "success";
    const isBusy = state.status === "uploading" || state.status === "analyzing";

    // Bring the result into view and move focus to it for keyboard / screen-reader users.
    useEffect(() => {
        if (!isSuccess) return;
        resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        resultRef.current?.focus({ preventScroll: true });
    }, [isSuccess]);

    useEffect(() => () => abortRef.current?.abort(), []);

    const handleSubmit = async (submission: ScanSubmission) => {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        setState(
            submission.kind === "image"
                ? { status: "uploading", progress: 0 }
                : { status: "analyzing", longText: submission.text.length > DEFAULT_LIMITS.chunkSizeChars },
        );

        try {
            const result = await submitScan(submission, {
                signal: controller.signal,
                onUploadProgress: (progress) => {
                    if (!controller.signal.aborted) setState({ status: "uploading", progress });
                },
                onUploadComplete: () => {
                    if (!controller.signal.aborted) setState({ status: "analyzing", longText: false });
                },
            });
            if (controller.signal.aborted) return;
            setState({ status: "success", result });
        } catch (error) {
            if (controller.signal.aborted) return;
            setState(
                error instanceof ScanClientError
                    ? { status: "error", kind: error.kind, message: error.message }
                    : { status: "error", kind: "general", message: GENERIC_ERROR },
            );
        }
    };

    const handleStop = () => {
        abortRef.current?.abort();
        setState({ status: "idle" });
    };

    const handleReset = () => setState({ status: "idle" });

    return (
        <section
        aria-labelledby="agent-panel-title"
        className="mx-auto mt-14 w-full max-w-6xl px-4 sm:mt-16 sm:px-6"
        >
        <div className="flex min-h-[22rem] flex-col rounded-3xl bg-brand-900 p-6 sm:min-h-[22rem] sm:p-8">
            <div className="flex items-center gap-3">
            <span
                aria-hidden="true"
                className="flex size-9 items-center justify-center rounded-full bg-brand-300 text-white"
            >
                <Sparkle className="size-4" fill="currentColor" />
            </span>
            <h2 id="agent-panel-title" className="text-sm font-medium text-white">
                AI Agents
            </h2>

            {isSuccess && (
                <button
                type="button"
                onClick={handleReset}
                className="ml-auto inline-flex items-center gap-2 rounded-full border border-white/30 px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                New scan
                </button>
            )}
            </div>

            {state.status === "success" ? (
            <div
                ref={resultRef}
                tabIndex={-1}
                aria-label="Scan result"
                className="mt-6 scroll-mt-4 focus:outline-none"
            >
                <ResultView result={state.result} />
            </div>
            ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 py-8">
                <PromptBox
                isBusy={isBusy}
                statusLabel={statusLabelFor(state)}
                onSubmit={handleSubmit}
                onStop={handleStop}
                />
                {state.status === "error" && (
                <p
                    role="alert"
                    data-error-kind={state.kind}
                    className="max-w-md text-center text-sm leading-relaxed text-red-200"
                >
                    {state.message}
                </p>
                )}
            </div>
            )}
        </div>
        </section>
    );
}
