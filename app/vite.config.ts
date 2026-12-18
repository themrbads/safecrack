import { type Connect, defineConfig, type Plugin } from "vite";

// The app's URL routes (/play/tail, /play/you, ...) all load play/index.html, the way the
// Worker serves them. Files (anything with an extension) pass through untouched.
const playRoutes = (): Plugin => {
  const rewrite: Connect.NextHandleFunction = (r, _res, next) => {
    // Typed loosely: the app's tsconfig has no Node types, and this is the only Node object used.
    const req = r as unknown as { url?: string };
    const [path = "", query] = (req.url ?? "").split("?");
    const base = process.env.BASE ?? "/";
    if (path.startsWith(`${base}play/`) && !/\.[a-z0-9]+$/i.test(path) && path !== `${base}play/`)
      req.url = `${base}play/${query ? `?${query}` : ""}`;
    next();
  };
  return {
    name: "play-routes",
    configureServer: (server) => void server.middlewares.use(rewrite),
    configurePreviewServer: (server) => void server.middlewares.use(rewrite),
  };
};

// A file next to this config, as a plain path (decoded, since the folder name has spaces).
const here = (file: string) => decodeURIComponent(new URL(file, import.meta.url).pathname);

// Two pages: the landing page (no Solana code) and the app at /play/.
// BASE lets GitHub Pages serve both from /safecrack/; the Worker serves them from /.
export default defineConfig({
  base: process.env.BASE ?? "/",
  define: { "process.env": {} },
  plugins: [playRoutes()],
  build: {
    rollupOptions: {
      // TanStack Query marks files "use client" for React Server Components; meaningless here.
      onwarn(warning, warn) {
        if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
      },
      input: {
        main: here("index.html"),
        play: here("play/index.html"),
        // The vault widget's script (and the style it imports): a separate small entry, served
        // at fixed paths because the Worker's frame page (/embed/vault) names them.
        embed: here("src/features/embed/widget.ts"),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === "embed" ? "embed/widget.js" : "assets/[name]-[hash].js"),
        assetFileNames: (asset) => ((asset.names ?? []).includes("embed.css") ? "embed/widget.css" : "assets/[name]-[hash][extname]"),
      },
    },
  },
});
