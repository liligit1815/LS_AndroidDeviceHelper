import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  // Desktop loads index.html through file://; root-relative assets point outside
  // app.asar. Relative URLs also work for the hosted preview.
  base: "./",
  build: {
    outDir: "dist/client",
  },
  optimizeDeps: {
    include: ["react", "react-dom/client"],
  },
  server: {
    host: "0.0.0.0",
    watch: { ignored: ["**/external/**", "**/tool/**", "**/release/**"] },
    allowedHosts: ["terminal.local"],
    warmup: {
      clientFiles: ["./src/main.jsx"],
    },
  },
  plugins: [react()],
});
