import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// UI-only sandbox for the Market panel. No Electron main/preload, no wallet
// service, no chain: the renderer runs against src/renderer/src/devMockMarket.ts.
export default defineConfig({
  root: "src/renderer",
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5197, strictPort: true },
});
