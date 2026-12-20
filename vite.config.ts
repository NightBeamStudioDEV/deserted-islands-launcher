import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// Renderer bundle. CSP is `script-src 'self'; style-src 'self'; font-src 'self'` (no inline anything), so:
//  - assetsInlineLimit 0: fonts/images are real files, never data: URIs inside CSS (font-src has no data:)
//  - modulePreload off: no inline polyfill; cssCodeSplit off: one stylesheet file
export default defineConfig({
  root: path.resolve(__dirname, "src/renderer"),
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(__dirname, "dist/renderer"),
    emptyOutDir: true,
    target: "esnext",
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    modulePreload: false,
    sourcemap: false,
    reportCompressedSize: false,
  },
});
