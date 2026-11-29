import { createImageHandler } from "@/lib/scan/api-handlers";

export const maxDuration = 60;

/** Image detection: POST multipart/form-data with a file field named "image" */
export const POST = createImageHandler();
