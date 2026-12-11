import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Load the nearest .env file (searching upward from `start`) into process.env.
 * Values already set in the environment win. Returns the file path, or undefined.
 */
export function loadEnv(start: string = process.cwd()): string | undefined {
  let dir = resolve(start);
  // Walk up one directory at a time until a .env is found or the filesystem root is reached.
  for (;;) {
    const file = join(dir, ".env");
    if (existsSync(file)) {
      process.loadEnvFile(file);
      return file;
    }
    const parent = dirname(dir);
    // dirname of the root is the root itself: stop without loading anything.
    if (parent === dir) return undefined;
    dir = parent;
  }
}
