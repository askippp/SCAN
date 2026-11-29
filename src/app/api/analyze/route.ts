import { createTextHandler } from "@/lib/scan/api-handlers";

// Long messages are analysed in several Gemini calls, so allow more time on platforms that cap it.
export const maxDuration = 60;

/** Text detection: POST { "text": string } */
export const POST = createTextHandler();
