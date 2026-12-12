/**
 * The server's only way to write a log line: one JSON object per line, which
 * Workers Logs indexes by field.
 *
 * Fields are plain strings, numbers or booleans on purpose. Ids, names of
 * tools, outcomes, codes and timings fit; rows, tool inputs, results, tokens
 * and SQL don't, so they can't slip into a log by accident (book lessons
 * 18.12 rule 6, and 19.10).
 */
export type LogValue = string | number | boolean | undefined;

export function logEvent(fields: { event: string } & Record<string, LogValue>, level: "log" | "error" = "log"): void {
  console[level](JSON.stringify(fields));
}

/**
 * Step 16: what an error may put in a log line. A driver's or library's
 * message can quote what it was given: an email, a connection string with
 * its password, a token. So every logged error goes through here: emails,
 * credentials in URLs, JWT-shaped strings and long hex or base64 runs are
 * masked, and the result is cut to 200 characters (SECURITY.md R9).
 */
export function errorSummary(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return raw
    .replace(/\/\/[^\s/@]+@/g, "//[credentials]@")
    .replace(/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, "[email]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[jwt]")
    .replace(/\b(npg|whsec|sk|pk|rk)_[\w-]+/g, "[secret]")
    .replace(/[A-Za-z0-9+/_-]{40,}={0,2}/g, "[redacted]")
    .slice(0, 200);
}
