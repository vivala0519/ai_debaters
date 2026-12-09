import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));

// Exercise the actual TypeScript modules while stubbing external services.
export function loadModule(path, stubs = {}) {
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const nativeRequire = createRequire(filename);
    const require = name => {
      if (Object.hasOwn(stubs, name)) return stubs[name];
      if (name === "server-only") return {};
      if (name.startsWith("@/")) return load(resolve(root, "src", `${name.slice(2)}.ts`));
      if (name.startsWith(".")) return load(resolve(dirname(filename), `${name}.ts`));
      return nativeRequire(name);
    };
    new Function("require", "module", "exports", outputText)(require, module, module.exports);
    return module.exports;
  }
  return load(resolve(root, path));
}
