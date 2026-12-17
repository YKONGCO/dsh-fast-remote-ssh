import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss()],
  // The client bundle runs inside the DSH renderer (a browser context) where
  // `process` does not exist. Vite's lib mode leaves `process.env.NODE_ENV`
  // untouched, so dependencies such as @tanstack/react-virtual crash with
  // "process is not defined" the first time a virtualizer is constructed.
  // Folding it at build time removes the reference entirely; scripts/build.mjs
  // additionally installs a runtime shim for anything that slips through.
  define:
    command === "build"
      ? { "process.env.NODE_ENV": JSON.stringify("production") }
      : {},
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src/client", import.meta.url)),
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    sourcemap: false,
    lib: {
      entry: "src/client/entry.tsx",
      formats: ["cjs"],
      fileName: () => "client.cjs",
    },
    rollupOptions: {
      external: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "react-dom/client",
      ],
      output: {
        inlineDynamicImports: true,
      },
    },
  },
  test: {
    include: ["src/client/tests/**/*.test.{ts,tsx}"],
    environment: "jsdom",
  },
}));
