// Builds dist/esm and dist/cjs with the TypeScript compiler alone (no bundler, no dependency).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsc = join(root, "..", "..", "node_modules", "typescript", "bin", "tsc");
rmSync(join(root, "dist"), { recursive: true, force: true });
for (const [dir, module, extra] of [
  ["esm", "ES2022", ["--moduleResolution", "bundler"]],
  ["cjs", "CommonJS", ["--moduleResolution", "bundler", "--ignoreDeprecations", "6.0"]],
]) {
  execFileSync(
    process.execPath,
    [
      tsc,
      "-p",
      join(root, "tsconfig.build.json"),
      "--module",
      module,
      ...extra,
      "--outDir",
      join(root, "dist", dir),
    ],
    { stdio: "inherit" },
  );
  mkdirSync(join(root, "dist", dir), { recursive: true });
  writeFileSync(
    join(root, "dist", dir, "package.json"),
    `${JSON.stringify({ type: dir === "esm" ? "module" : "commonjs" })}\n`,
  );
}
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
console.log(`built ${pkg.name}@${pkg.version}`);
