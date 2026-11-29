"use client";

import { useId, useRef, useState } from "react";
import { ArrowUp, Plus, Square, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatFileSize, validateImageFile, validateTextInput } from "@/lib/input-validation";
import { DEFAULT_LIMITS, IMAGE_MIME_TYPES } from "@/lib/scan/limits";
import type { ScanSubmission } from "@/lib/scan-client";

interface PromptBoxProps {
    /** True while a scan is running (uploading or analyzing). */
    isBusy: boolean;
    /** Text shown above the field while busy, e.g. "Analyzing". */
    statusLabel?: string;
    onSubmit: (submission: ScanSubmission) => void;
    onStop: () => void;
}

const MAX_TEXTAREA_HEIGHT = 128;
const COUNTER_THRESHOLD = 0.8;

export function PromptBox({ isBusy, statusLabel, onSubmit, onStop }: PromptBoxProps) {
    const inputId = useId();
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [text, setText] = useState("");
    const [file, setFile] = useState<File | null>(null);
    const [validationMessage, setValidationMessage] = useState<string | null>(null);

    const canSubmit = file !== null || text.trim().length > 0;
    const showCounter = text.length >= DEFAULT_LIMITS.inputMaxChars * COUNTER_THRESHOLD;

    const resizeTextarea = () => {
        const element = textareaRef.current;
        if (!element) return;
        element.style.height = "auto";
        element.style.height = `${Math.min(element.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`;
    };

    const submit = () => {
        if (isBusy || !canSubmit) return;

        if (file) {
            const problem = validateImageFile(file);
            if (problem) {
                setValidationMessage(problem);
                return;
            }
            setValidationMessage(null);
            onSubmit({ kind: "image", file });
            return;
        }

        const problem = validateTextInput(text);
        if (problem) {
            setValidationMessage(problem);
            return;
        }
        setValidationMessage(null);
        onSubmit({ kind: "text", text: text.trim() });
    };

    const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        submit();
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
        }
    };

    const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const selected = event.target.files?.[0];
        event.target.value = "";
        if (!selected) return;

        const problem = validateImageFile(selected);
        if (problem) {
            setValidationMessage(problem);
            return;
        }
        setValidationMessage(null);
        setFile(selected);
    };

    const removeFile = () => {
        setFile(null);
        setValidationMessage(null);
    };

    return (
        <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-xl bg-white p-3 shadow-lg"
        >
            <p
            role="status"
            aria-live="polite"
            className={cn("min-h-4 truncate text-xs text-brand-900", !statusLabel && "sr-only")}
            >
                {statusLabel ?? "Ready"}
            </p>

            <div className="mt-3 flex items-end gap-2 rounded-[1.5rem] bg-surface-muted py-1.5 pl-3 pr-1.5 shadow-md">
                <button
                type="button"
                disabled={isBusy}
                aria-label="Attach an image"
                title="Attach a JPEG, PNG or WebP screenshot"
                onClick={() => fileInputRef.current?.click()}
                className="mb-0.5 rounded-full p-1 text-brand-900 focus-visible:outline-2 focus-visible:outline-brand-900 disabled:opacity-40"
                >
                    <Plus className="size-4.5" />
                </button>
                <input
                ref={fileInputRef}
                type="file"
                accept={IMAGE_MIME_TYPES.join(",")}
                className="hidden"
                onChange={handleFileChange}
                />

                <label htmlFor={inputId} className="sr-only">
                    Text, link or image to scan
                </label>

                <textarea
                id={inputId}
                ref={textareaRef}
                rows={1}
                value={text}
                readOnly={isBusy}
                disabled={file !== null}
                onChange={(event) => {
                    setText(event.target.value);
                    setValidationMessage(null);
                    resizeTextarea();
                }}
                onKeyDown={handleKeyDown}
                placeholder={file ? "Image attached. Press the arrow to scan." : "Upload text, link, or image to generate"}
                className="min-w-0 flex-1 resize-none self-center bg-transparent py-1.5 text-[14px] leading-snug text-brand-900 placeholder:text-brand-900/80 focus:outline-none"
                />

                {isBusy ? (
                <button
                    type="button"
                    aria-label="Stop analyzing"
                    onClick={onStop}
                    className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#000000]/10 text-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-900"
                >
                    <Square className="size-2.5" fill="currentColor" />
                </button>
                ) : (
                    <button
                    type="submit"
                    aria-label="Scan"
                    disabled={!canSubmit}
                    className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[#468ADD] text-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-900 disabled:opacity-40"
                    >
                        <ArrowUp className="size-4.5" />
                    </button>
                )}
            </div>

            {file && (
                <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-surface-muted px-3 py-1.5 text-xs text-brand-900">
                    <span className="min-w-0 truncate">
                        {file.name} <span className="text-brand-900/60">({formatFileSize(file.size)})</span>
                    </span>
                    <button
                    type="button"
                    onClick={removeFile}
                    disabled={isBusy}
                    aria-label="Remove attached image"
                    className="shrink-0 rounded-full p-0.5 hover:bg-black/10 disabled:opacity-40"
                    >
                        <X className="size-3.5" />
                    </button>
                </div>
            )}

            {showCounter && !file && (
                <p className="mt-2 text-right text-[11px] text-brand-900/60">
                    {text.length.toLocaleString("en-US")} / {DEFAULT_LIMITS.inputMaxChars.toLocaleString("en-US")}
                </p>
            )}

            {validationMessage && (
                <p role="alert" className="mt-2 text-xs leading-relaxed text-red-700">
                    {validationMessage}
                </p>
            )}
        </form>
    );
}
