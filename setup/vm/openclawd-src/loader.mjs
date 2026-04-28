// loader.mjs — Custom Node.js ESM loader that resolves extensionless imports
// Usage: node --loader ./loader.mjs dist/server.js

import { resolve as nodeResolve } from "node:path";
import { existsSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";

export async function resolve(specifier, context, nextResolve) {
  // Only resolve relative imports that don't already have an extension
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    if (!specifier.match(/\.\w+$/)) {
      const parentDir = context.parentURL
        ? fileURLToPath(new URL(".", context.parentURL))
        : process.cwd();
      const withJs = nodeResolve(parentDir, specifier + ".js");
      if (existsSync(withJs)) {
        return nextResolve(specifier + ".js", context);
      }
      // Try as directory with index.js
      const indexJs = nodeResolve(parentDir, specifier, "index.js");
      if (existsSync(indexJs)) {
        return nextResolve(specifier + "/index.js", context);
      }
    }
  }
  return nextResolve(specifier, context);
}
