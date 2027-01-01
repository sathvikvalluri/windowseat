import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "allow" });

test("a saved flight opens without a connection, and can be removed", async ({ page, context }) => {
  test.setTimeout(90_000);
  await context.route("https://s3.amazonaws.com/**", (r) => r.abort());
  await page.goto("/?from=SEA&to=PDX&date=2026-06-20&time=11:00");
  await expect(page.getByRole("heading", { name: "Sit on the left" })).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.getByRole("button", { name: "Save for offline" }).click();
  await expect(page.getByText("it will work in the air")).toBeVisible({ timeout: 60_000 });
  const picture = page.getByRole("img", { name: /Simulated view from the left/ });
  await expect(picture).toHaveAttribute("data-drawn", "true", { timeout: 30_000 });

  // Clear the ordinary browser cache, so only what the app stored can answer.
  await (await context.newCDPSession(page)).send("Network.clearBrowserCache");
  await context.setOffline(true);
  await page.goto("/");
  await page.getByRole("button", { name: /^SEA to PDX.*sit on the left/ }).click();
  await expect(page.getByRole("heading", { name: "Sit on the left" })).toBeVisible();
  await expect(page.getByText(/Route of a real flight, /).first()).toBeVisible();
  await expect(picture).toHaveAttribute("data-drawn", "true", { timeout: 30_000 });
  await page.getByRole("button", { name: /min Mount Rainier/ }).click();
  const photo = page.getByRole("img", { name: "Mount Rainier", exact: true });
  await photo.scrollIntoViewIfNeeded();
  await expect.poll(() => photo.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(200);

  await page.getByRole("button", { name: "Remove from this device" }).click();
  await expect(page.getByRole("button", { name: "Save for offline" })).toBeVisible();
  await page.goto("/");
  await expect(page.getByLabel("From")).toBeVisible();
  await expect(page.getByText("Saved on this device")).toHaveCount(0);
});
