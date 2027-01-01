import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("https://s3.amazonaws.com/**", (r) => r.abort());
});

const FLIGHT = "/?from=SEA&to=PDX&date=2026-06-20&time=11:00";

async function audit(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 4).join(" | ")}`)).toEqual([]);
}

for (const scheme of ["light", "dark"] as const) {
  test(`no automatic accessibility failures, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/");
    await expect(page.getByLabel("From")).toBeVisible();
    await audit(page);
    await page.goto(FLIGHT);
    await expect(page.getByRole("heading", { name: "Sit on the left" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "What you will pass" })).toBeVisible();
    await audit(page);
    for (const tab of ["Options", "Route and sources"]) {
      await page.getByRole("tab", { name: tab }).click();
      await audit(page);
    }
    await page.getByRole("button", { name: "Left window", exact: true }).click();
    await audit(page);
  });
}

test("a flight can be searched, read and scrubbed with the keyboard alone", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("From")).toBeVisible();
  const reach = async (name: string | RegExp, role: "combobox" | "button" | "slider") => {
    const target = page.getByRole(role, { name, exact: typeof name === "string" }).first();
    for (let i = 0; i < 60; i++) {
      if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
      await page.keyboard.press("Tab");
    }
    throw new Error(`Could not reach ${name}`);
  };
  await reach("From", "combobox");
  await page.keyboard.type("seattle");
  await page.keyboard.press("Enter");
  await reach("To", "combobox");
  await page.keyboard.type("pdx");
  await page.keyboard.press("Enter");
  await page.getByLabel("Date").fill("2026-06-20");
  await page.getByLabel("Departs, local time").fill("11:00");
  await reach("Find my side", "button");
  await page.keyboard.press("Enter");
  const answer = page.getByRole("heading", { level: 1, name: "Sit on the left" });
  await expect(answer).toBeVisible();
  // The form is gone, so focus must land on the answer and not at the top of the page.
  await expect(answer).toBeFocused();
  const skip = page.getByRole("link", { name: "Skip to the flight timeline" });
  await skip.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /^Previous sight/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeFocused();
  await reach("Position in flight", "slider");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("Position in flight")).toHaveAttribute("aria-valuetext", /\b1 min after take-off/);
});

test("nothing is cut off at 320 pixels wide, which is what 400% zoom gives", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of ["/", FLIGHT]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByLabel(path === "/" ? "From" : "Position in flight")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});
