import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Load the nearest .env file (searching upward from `start`) into process.env.
 * Values already set in the environment win. Returns the file path, or undefined.
 */
export function loadEnv(start: string = process.cwd()): string | undefined {
  let dir = resolve(start);
  for (;;) {
    const file = join(dir, ".env");
    if (existsSync(file)) {
      process.loadEnvFile(file);
      return file;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}
