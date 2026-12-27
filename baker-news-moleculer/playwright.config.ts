import { defineConfig } from "@playwright/test";

/** Visual tests. The other tests run with `node --test`. */
export default defineConfig({
  testDir: "test/visual",
  snapshotPathTemplate: "{testDir}/screenshots/{arg}{ext}",
  forbidOnly: Boolean(process.env.CI),
  // A missing reference image is a failure. Only `--update-snapshots` creates one.
  updateSnapshots: "none",
  // The default (0.2) misses a change to a nearby shade, such as orange-100 to orange-50
  expect: { toHaveScreenshot: { threshold: 0.01 } },
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    // The browser from compose.yml, because fonts differ between computers. It reaches the web app on this computer.
    connectOptions: {
      wsEndpoint: process.env.PLAYWRIGHT_URL ?? "ws://localhost:3001",
      exposeNetwork: "<loopback>",
    },
  },
});
