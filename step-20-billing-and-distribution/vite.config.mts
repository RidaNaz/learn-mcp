import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

const generatedWorkerAssets = {
	name: "build-worker-assets",
	enforce: "pre" as const,
	buildStart() {
		const scripts = ["build-widgets.ts", "build-skills.ts"];
		for (const script of scripts) {
			execFileSync(process.execPath, [join(import.meta.dirname, "scripts", script)], { stdio: "inherit" });
		}
	},
};

export default defineConfig({
	plugins: [generatedWorkerAssets, cloudflare()],
});
