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
