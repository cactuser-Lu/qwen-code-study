import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => {
  const variant = mode === "handlewriting" ? "handlewriting" : "reference";
  return {
    root: fileURLToPath(new URL(`./${variant}/web/`, import.meta.url)),
    esbuild: { jsx: "automatic" },
    build: {
      outDir: fileURLToPath(new URL(`./dist/web-${variant}/`, import.meta.url)),
      emptyOutDir: true,
    },
  };
});
