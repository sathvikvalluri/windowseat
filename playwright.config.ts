import { defineConfig, devices } from "@playwright/test";

// PLAYWRIGHT_CHROMIUM points at an already installed browser when set.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM || undefined;

export default defineConfig({
  testDir: "e2e",
  timeout: process.env.CI ? 90_000 : 45_000,
  fullyParallel: true,
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  // CI has two slow processors, no graphics card and two tests at a time, all drawing maps and window views.
  expect: { timeout: process.env.CI ? 20_000 : 5_000 },
  use: {
    // The offline test turns this back on; elsewhere it would bypass request interception.
    serviceWorkers: "block",
    baseURL: "http://localhost:3100",
    trace: "retain-on-failure",
    launchOptions: { executablePath, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
  ],
  webServer: { command: "npm start -- -p 3100", url: "http://localhost:3100", reuseExistingServer: !process.env.CI },
});
