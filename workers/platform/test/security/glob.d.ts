// Vite's import.meta.glob, which the vitest plugin provides at run time: used with ?raw to read the
// Worker's source files in the lint-style tests (node:fs cannot see the repo from workerd).
interface ImportMeta {
  glob(
    pattern: string,
    options?: { query?: string; import?: string; eager?: boolean },
  ): Record<string, unknown>;
}
