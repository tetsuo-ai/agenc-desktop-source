import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Standalone UI fixture. No Desktop main, preload, daemon or wallet.
export default defineConfig({
  root: "src/renderer",
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5199, strictPort: true },
});
