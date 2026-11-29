const KEY_PATTERNS = [/AIza[0-9A-Za-z_-]{20,}/g, /AQ\.[0-9A-Za-z_.-]{20,}/g, /key=[^&\s"']+/gi];

/** Removes anything that looks like an API key and shortens long text. */
export function redactSecrets(value: string, extraSecrets: ReadonlyArray<string | undefined> = []): string {
  let result = value;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 8) result = result.split(secret).join("[redacted]");
  }
  for (const pattern of KEY_PATTERNS) result = result.replace(pattern, "[redacted]");
  return result.replace(/\s+/g, " ").slice(0, 400);
}

/**
 * Server-side log line. Never pass user input here: only error names,
 * status codes and provider messages. Secrets are redacted defensively.
 */
export function logServerError(scope: string, detail: string, secrets: ReadonlyArray<string | undefined> = []): void {
  console.error(`[scan:${scope}] ${redactSecrets(detail, secrets)}`);
}
