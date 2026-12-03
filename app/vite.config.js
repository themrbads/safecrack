import { defineConfig } from "vite";
import { resolve } from "node:path";

// Two pages: the landing page (no Solana code) and the app at /play/.
// BASE lets GitHub Pages serve both from /safecrack/.
// JSX is compiled by esbuild directly (no Babel plugin needed).
export default defineConfig({
  base: process.env.BASE ?? "/",
  esbuild: { jsx: "automatic" },
  define: { "process.env": {} },
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        play: resolve(import.meta.dirname, "play/index.html"),
      },
    },
  },
});
