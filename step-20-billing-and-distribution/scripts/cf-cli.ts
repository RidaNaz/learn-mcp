import { execFileSync } from "node:child_process";
import { join } from "node:path";

const cfEntrypoint = join(import.meta.dirname, "..", "node_modules", "cf", "bin", "cf");

export function runCf(args: string[]): string {
  return execFileSync(process.execPath, [cfEntrypoint, ...args], {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
  });
}
