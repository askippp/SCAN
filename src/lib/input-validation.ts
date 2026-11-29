import { DEFAULT_LIMITS, IMAGE_MIME_TYPES } from "./scan/limits.ts";

/**
 * Early, friendly validation in the browser. It is NOT a security control:
 * the server repeats every check and never trusts the browser's file type.
 */
export function validateTextInput(text: string, maxChars: number = DEFAULT_LIMITS.inputMaxChars): string | null {
  if (text.trim().length === 0) return "Please enter a message or link to scan.";
  if (text.length > maxChars) {
    return `This text is ${text.length.toLocaleString("en-US")} characters long. The maximum is ${maxChars.toLocaleString("en-US")}. Nothing was cut off, so please shorten it.`;
  }
  return null;
}

export function validateImageFile(
  file: { size: number; type: string },
  maxBytes: number = DEFAULT_LIMITS.imageMaxBytes,
): string | null {
  if (file.size === 0) return "That file is empty.";
  if (file.type !== "" && !(IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) {
    return "Only JPEG, PNG and WebP images are supported.";
  }
  if (file.size > maxBytes) {
    return `That image is ${(file.size / (1024 * 1024)).toFixed(1)} MB. The maximum is ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`;
  }
  return null;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
