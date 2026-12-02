import { defineConfig, devices } from "../../web/node_modules/@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default defineConfig({
  testDir: ".",
  testMatch: "viewer*.browser.spec.ts",
  workers: 1,
  reporter: "list",
  outputDir: join(tmpdir(), "sharedmind-viewer-playwright"),
  use: { trace: "off", screenshot: "off" },
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 1000 },
      },
    },
    {
      name: "mobile",
      use: { ...devices["iPhone 13"], defaultBrowserType: "chromium" },
    },
  ],
});
