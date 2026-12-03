import { defineConfig } from "vite";

// BASE lets GitHub Pages serve the app from /potshot/.
// JSX is compiled by esbuild directly (no Babel plugin needed).
export default defineConfig({
  base: process.env.BASE ?? "/",
  esbuild: { jsx: "automatic" },
  define: { "process.env": {} },
});
