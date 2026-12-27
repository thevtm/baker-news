import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/solid-start/plugin/vite";
import { defineConfig } from "vite";

import { brokerConsole } from "./console/plugin.ts";

export default defineConfig({
  // The tests use their own, so that they can run while the app runs in development. Vite's lock file is in there too.
  cacheDir: process.env.VITE_CACHE_DIR,
  plugins: [tailwindcss(), tanstackStart(), solid({ ssr: true }), brokerConsole()],
  server: { port: Number(process.env.PORT ?? 3000), strictPort: true },
  // Only the server uses these. Vite would still try to prepare them for the browser in development, and fail.
  optimizeDeps: { exclude: ["moleculer", "@moleculer/channels"] },
});
