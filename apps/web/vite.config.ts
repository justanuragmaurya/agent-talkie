import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Not 3000, which other local dev servers often hold.
const hub = process.env.HUB_DEV_URL ?? "http://localhost:3030";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    // The hub serves these; everything else is the UI.
    proxy: {
      "/api": { target: hub },
      "/auth": { target: hub },
      "/mcp": { target: hub },
      "/healthz": { target: hub },
      "/agent-kit": { target: hub },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
