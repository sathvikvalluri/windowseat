import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  // Tests must not depend on the public tile host, and the app must cope without it.
  await page.route("https://s3.amazonaws.com/**", (r) => r.abort());
  page.on("pageerror", (e) => { throw e; });
});

const SEA_PDX = "/?from=SEA&to=PDX&date=2026-06-20&time=11:00";

test("search by airports ends in a recommendation @mobile", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("From").fill("seattle");
  await page.getByRole("option", { name: /SEA/ }).click();
  await page.getByLabel("To", { exact: true }).fill("pdx");
  await page.keyboard.press("Enter");
  await page.getByLabel("Date").fill("2026-06-20");
  await page.getByLabel("Departs, local time").fill("11:00");
  await page.getByRole("button", { name: "Find my side" }).click();
  await expect(page.getByRole("heading", { name: "Sit on the left" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Mount Rainier/ })).toContainText("Left");
  await expect(page).toHaveURL(/from=SEA&to=PDX/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("search by flight number uses the bundled route list", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Flight number" }).click();
  await page.getByLabel("Flight number", { exact: true }).last().fill("UA1");
  await page.getByLabel("Departs, local time").fill("22:00");
  await page.getByRole("button", { name: "Find my side" }).click();
  await expect(page.getByText("SFO to SIN")).toBeVisible();
});

test("an unknown flight number explains what to do instead", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Flight number" }).click();
  await page.getByLabel("Flight number", { exact: true }).last().fill("ZZ9999");
  await page.getByLabel("Departs, local time").fill("10:00");
  await page.getByRole("button", { name: "Find my side" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Search by airports instead" })).toBeVisible();
});

test("missing time is asked for", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Find my side" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "local departure time" })).toBeVisible();
});

test("scrubbing, playing and selecting a landmark move the plane", async ({ page }) => {
  await page.goto(SEA_PDX);
  await expect(page.getByRole("heading", { name: "Sit on the left" })).toBeVisible();
  const slider = page.getByLabel("Position in flight");
  // Opens on the best view from the left, not on the runway.
  await expect(slider).toHaveAttribute("aria-valuetext", /1\d min after take-off/);
  await expect(page.getByRole("region", { name: "Compare sides" })).toContainText("Mount Rainier");
  await slider.fill("600");
  await expect(slider).toHaveAttribute("aria-valuetext", /10 min after take-off/);
  await page.getByRole("button", { name: /min Mount St\. Helens/ }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", /1[5-9] min after take-off/);
  await page.getByRole("button", { name: "Play" }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", /(2|3)\d min after take-off/, { timeout: 20_000 });
});

test("preferences are stored in the link and survive a reload", async ({ page }) => {
  await page.goto(SEA_PDX);
  await page.getByRole("button", { name: "Coasts and islands" }).click();
  await expect(page).toHaveURL(/prefs=coasts/);
  await expect(page.getByRole("heading", { name: "Either side works" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Either side works" })).toBeVisible();
});

test("a bad link fails politely", async ({ page }) => {
  await page.goto("/?from=QQQ&to=PDX&date=2026-06-20&time=11:00");
  await expect(page.getByText("One of those airport codes isn't in the list.")).toBeVisible();
});

test("says where the route came from", async ({ page }) => {
  await page.goto(SEA_PDX);
  await expect(page.getByText(/This route is a real flight/)).toBeVisible();
  await expect(page.getByRole("link", { name: "ODbL 1.0" })).toBeVisible();
  await page.goto("/?from=ZRH&to=MXP&date=2026-06-20&time=11:00");
  await expect(page.getByText(/This route is an estimate/)).toBeVisible();
});

test("landmark photos load and carry credit", async ({ page }) => {
  await page.goto(SEA_PDX);
  const photo = page.getByRole("img", { name: "Mount Rainier", exact: true });
  await photo.scrollIntoViewIfNeeded();
  await expect.poll(() => photo.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(200);
  await expect(page.getByRole("figure").filter({ has: photo })).toContainText(/CC|Public domain/);
});

test("a known runway is used and kept in the link", async ({ page }) => {
  await page.goto(SEA_PDX);
  await page.getByLabel("Leaving SEA").selectOption({ label: "Toward the north (34C/34L/34R)" });
  await expect(page).toHaveURL(/dep=0/);
  await expect(page.getByText("Heading").locator("..")).toContainText(/00\d°|35\d°/);
  await page.getByLabel("Leaving SEA").selectOption({ label: "Toward the south (16C/16L/16R)" });
  await expect(page.getByText("Heading").locator("..")).toContainText(/1[78]\d°/);
});

test("a polar flight gets a view from above the pole", async ({ page }) => {
  await page.goto("/?from=JFK&to=HKG&date=2026-06-20&time=11:00");
  await page.getByLabel("Position in flight").fill("23400");
  await expect(page.getByRole("img", { name: "The flight seen from above the North Pole" })).toBeVisible();
});

test("window views use satellite colors and typical clouds that can be hidden", async ({ page }) => {
  const colors: string[] = [];
  page.on("response", (r) => { if (r.ok() && /satellite\/(7|9|near)\//.test(r.url())) colors.push(r.url()); });
  await page.goto("/?from=SEA&to=PDX&date=2027-01-15&time=11:00");
  await expect(page.getByRole("heading", { level: 1, name: /Sit on|Either side/ })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "This route is usually cloudy in January, going by past years" })).toBeVisible();
  await expect(page.getByText(/January average, not a forecast, and its shapes are made up/)).toBeVisible();
  await expect.poll(() => colors.some((u) => u.includes("near/SEA")) && colors.some((u) => u.includes("satellite/7/"))
    && colors.some((u) => u.includes("satellite/9/"))).toBe(true);
  const cloudy = page.getByRole("img", { name: "Simulated view from the left side, with typical clouds" });
  await expect(cloudy).toBeVisible();
  // The picture has sky at the top, and more than one color.
  await expect(cloudy).toHaveAttribute("data-drawn", "true", { timeout: 30_000 });
  const [top, colorsSeen] = await cloudy.evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set<number>();
    for (let i = 0; i < d.length; i += 4) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    return [[d[0], d[2]], seen.size];
  });
  expect(top[1]).toBeGreaterThan(top[0]);
  expect(colorsSeen).toBeGreaterThan(500);
  await page.getByRole("button", { name: "Show typical clouds" }).click();
  await expect(cloudy).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Show typical clouds" })).toHaveAttribute("aria-pressed", "false");
});

test("still answers when the cloud averages will not load", async ({ page }) => {
  await page.route("**/data/clouds/**", (r) => r.abort());
  await page.goto("/?from=SEA&to=PDX&date=2027-01-15&time=11:00");
  await expect(page.getByRole("heading", { name: "Sit on the left" })).toBeVisible();
  await expect(page.getByText(/going by past years/)).toHaveCount(0);
});
