import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// UI-only sandbox. No Electron main/preload, Core process or credentials.
export default defineConfig({
  root: "src/renderer",
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5193, strictPort: true },
});
