import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/solid-start/plugin/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss(), tanstackStart(), solid({ ssr: true })],
  server: { port: Number(process.env.PORT ?? 3000), strictPort: true },
  // Only the server uses these. Vite would still try to prepare them for the browser in development, and fail.
  optimizeDeps: { exclude: ["moleculer", "@moleculer/channels"] },
});
