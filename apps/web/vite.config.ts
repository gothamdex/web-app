import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // Relative asset paths so the build also works from IPFS gateways and the desktop app.
  base: "./",
});
