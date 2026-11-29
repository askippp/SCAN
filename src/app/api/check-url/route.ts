import { createUrlHandler } from "@/lib/scan/api-handlers";

export const maxDuration = 30;

/** URL detection: POST { "url": string } */
export const POST = createUrlHandler();
