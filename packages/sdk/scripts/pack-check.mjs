// `npm pack` must produce the tarball, with no dependencies and under 30 KB (ADR 0028).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const LIMIT = 30 * 1024;
const out = mkdtempSync(join(tmpdir(), "sdk-pack-"));
try {
  execFileSync(process.execPath, [join(root, "scripts", "build.mjs")], { stdio: "inherit" });
  const name = execFileSync("npm", ["pack", "--pack-destination", out, "--silent"], {
    cwd: root,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .pop();
  const size = statSync(join(out, name)).size;
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (pkg.dependencies && Object.keys(pkg.dependencies).length)
    throw new Error("runtime dependencies are not allowed");
  console.log(`${name}: ${size} bytes (limit ${LIMIT})`);
  if (size > LIMIT) throw new Error(`tarball is ${size} bytes, over the ${LIMIT} byte limit`);
  if (process.argv.includes("--keep")) console.log(join(out, name));
  else rmSync(out, { recursive: true, force: true });
} catch (e) {
  rmSync(out, { recursive: true, force: true });
  throw e;
}
