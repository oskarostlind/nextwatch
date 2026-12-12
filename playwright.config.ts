import { defineConfig, devices } from "@playwright/test";
import { BASE_URL, GUEST_STATE } from "./e2e/env";

/**
 * E2E-sviten (Playwright) — kör mot en deployad sajt, normalt Vercel-previewn
 * för en PR (.github/workflows/e2e.yml). Se e2e/env.ts för varför.
 *
 * Testar BETEENDE, inte utseende: selektorer går via roll/namn/text, och
 * texterna slås upp i messages/sv.json (e2e/i18n.ts).
 *
 * Lokalt: E2E_BASE_URL=<url> [VERCEL_AUTOMATION_BYPASS_SECRET=…] npm run test:e2e
 */
const isCI = !!process.env.CI;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "test-results",
  // En gäst delas av alla specar och watchlist-specen ändrar den — kör i tur
  // och ordning. Sviten är liten; det här håller den deterministisk.
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: isCI ? [["github"], ["html", { open: "never" }], ["list"]] : [["list"], ["html", { open: "never" }]],

  use: {
    baseURL: BASE_URL || undefined,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },

  projects: [
    { name: "setup", testMatch: /guest\.setup\.ts/, teardown: "teardown" },
    { name: "teardown", testMatch: /guest\.teardown\.ts/ },
    {
      // Appen är mobil-först (max-w-md-ramen).
      name: "mobil",
      testDir: "./e2e/specs",
      dependencies: ["setup"],
      use: {
        ...devices["Pixel 7"],
        viewport: { width: 390, height: 844 },
        storageState: GUEST_STATE,
      },
    },
  ],
});
