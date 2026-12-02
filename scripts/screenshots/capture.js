/*
 * Captures every scene of scenes.js into media/screenshots/<scene>.png
 * (520 CSS px wide, 2x pixel ratio). Playwright snippet: receives a page,
 * e.g. via the Playwright MCP tool `browser_run_code` with this file.
 *
 * Prerequisites: `npm run build` and the repository root served on
 * http://127.0.0.1:8765 (`python3 -m http.server 8765 --bind 127.0.0.1`).
 */
async (page) => {
  const BASE = "http://127.0.0.1:8765/scripts/screenshots/index.html";
  // Relative to the Playwright server's working directory (the workspace root
  // for the Playwright MCP server started by the editor).
  const OUT = "media/screenshots";
  await page.goto(`${BASE}?scene=none`);
  const heights = await page.evaluate(() => window.SCENE_HEIGHTS);
  const browser = page.context().browser();
  const done = [];
  for (const [name, height] of Object.entries(heights)) {
    const ctx = await browser.newContext({
      viewport: { width: 520, height },
      deviceScaleFactor: 2
    });
    const p = await ctx.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.goto(`${BASE}?scene=${encodeURIComponent(name)}`);
    await p.waitForFunction(() => document.title === "ready", null, { timeout: 10000 });
    await p.screenshot({ path: `${OUT}/${name}.png` });
    await ctx.close();
    done.push(errors.length ? `${name}: ${errors.join(" | ")}` : name);
  }
  return { out: OUT, done };
};
