import * as esbuild from "esbuild";
import { mkdir } from "node:fs/promises";

const watch = process.argv.includes("--watch");

/** @type {import("esbuild").BuildOptions} */
const base = {
  bundle: true,
  sourcemap: true,
  logLevel: "info"
};

/** @type {import("esbuild").BuildOptions} */
const extensionConfig = {
  ...base,
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  platform: "node",
  target: "node18.19",
  format: "cjs",
  // ESM-Einstieg bevorzugen: der UMD-Build von jsonc-parser lädt seine
  // Module per dynamischem require("./impl/…"), das esbuild nicht
  // auflöst – im .vsix (ohne node_modules) würde die Aktivierung scheitern.
  mainFields: ["module", "main"],
  external: ["vscode"]
};

/** @type {import("esbuild").BuildOptions} */
const webviewConfig = {
  ...base,
  entryPoints: ["src/webview/webview.ts"],
  outdir: "dist",
  platform: "browser",
  target: "es2022",
  format: "iife",
  globalName: "opencodeChatWebview"
};

await mkdir("dist", { recursive: true });

if (watch) {
  const [extCtx, webCtx] = await Promise.all([
    esbuild.context(extensionConfig),
    esbuild.context(webviewConfig)
  ]);
  await Promise.all([extCtx.watch(), webCtx.watch()]);
  console.log("watching…");
} else {
  await Promise.all([esbuild.build(extensionConfig), esbuild.build(webviewConfig)]);
}
