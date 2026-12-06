import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// UI-only preview; no Electron preload, daemon connection or credentials.
export default defineConfig({
  root: "src/renderer",
  base: "./",
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5194, strictPort: true },
  build: { target: "esnext", rollupOptions: { input: "src/renderer/chart-gallery.html" } },
});
