import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const allowed = { core: [], sdk: [], mcp: ["sdk"], agent: ["sdk"], server: ["core", "sdk"], web: ["sdk"] };

function checkDirectory(root, dir, dependencies) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      checkDirectory(root, path, dependencies);
      continue;
    }
    if (!/\.tsx?$/.test(path)) continue;
    const source = readFileSync(path, "utf8");
    for (const [, specifier] of source.matchAll(/(?:from\s+|import\s*\(?|require\()\s*["']([^"']+)["']/g)) {
      if (specifier.startsWith(".") && relative(root, resolve(dir, specifier)).startsWith("..")) {
        throw Error(path + " crosses a package boundary via " + specifier);
      }
      if (specifier.startsWith("@rmud3/") && !dependencies.includes(specifier.split("/")[1])) {
        throw Error(path + " cannot import " + specifier);
      }
    }
  }
}

for (const [name, dependencies] of Object.entries(allowed)) {
  const root = join("packages", name);
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const runtime = Object.keys(manifest.dependencies);
  if (name === "sdk" && runtime.join() !== "socket.io-client") throw Error("Unexpected SDK dependencies");
  for (const dependency of runtime) {
    if (dependency.startsWith("@rmud3/") && !dependencies.includes(dependency.split("/")[1])) {
      throw Error(name + " cannot depend on " + dependency);
    }
  }
  if (name !== "web") checkDirectory(root, join(root, "dist"), dependencies);
  for (const folder of name === "web" ? ["app", "components", "lib", "node"] : ["src"]) {
    checkDirectory(root, join(root, folder), dependencies);
  }
}
