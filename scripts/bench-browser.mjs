// Browser timings against a running production server: node scripts/bench-browser.mjs [url]
import { chromium } from "@playwright/test";

const base = process.argv[2] ?? "http://localhost:3000";
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "localhost" } : undefined;
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined, proxy,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
for (const [from, to] of [["SEA", "PDX"], ["EWR", "SFO"], ["JFK", "HKG"]]) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  let bytes = 0;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  cdp.on("Network.loadingFinished", (e) => { bytes += e.encodedDataLength; });
  const t = Date.now();
  await page.goto(`${base}/?from=${from}&to=${to}&date=2026-06-20&time=11:00`);
  await page.getByRole("heading", { level: 1, name: /Sit on|Either side/ }).waitFor();
  const answer = Date.now() - t;
  const kb = Math.round(bytes / 1024);
  const engine = await page.evaluate(() => performance.getEntriesByName("recommend")[0]?.duration);
  await page.waitForTimeout(3000);
  await page.getByRole("button", { name: "Play" }).click();
  const fps = await page.evaluate(() => new Promise((done) => {
    let n = 0;
    const start = performance.now();
    requestAnimationFrame(function f(now) {
      n++;
      if (now - start > 4000) done((n / (now - start)) * 1000);
      else requestAnimationFrame(f);
    });
  }));
  console.log(`${from}-${to}: answer shown ${answer} ms (cold cache), engine ${Math.round(engine)} ms, ${kb} KB by then, playback ${fps.toFixed(0)} fps`);
  await page.close();
}
console.log(await browser.version(), "software rendering (SwiftShader)");
await browser.close();
