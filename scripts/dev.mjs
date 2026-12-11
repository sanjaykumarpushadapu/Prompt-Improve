// Starts the API server and the React dev server together. Ctrl+C stops both.
// Assumes core is already built (`npm run dev` does that before running this script).
import { spawn } from "node:child_process";

// On Windows npm is `npm.cmd`, which spawn can only run through a shell.
const procs = [
  spawn("npm", ["run", "dev", "-w", "@prompt-improver/server"], { stdio: "inherit", shell: process.platform === "win32" }),
  spawn("npm", ["run", "dev", "-w", "@prompt-improver/web"], { stdio: "inherit", shell: process.platform === "win32" }),
];
/** Kill both child processes. */
const stop = () => procs.forEach((p) => p.kill());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
// If either server crashes (non-zero exit), stop the other and exit with the same code.
// A clean exit (code 0 or null from a signal) leaves the other running.
procs.forEach((p) => p.on("exit", (code) => { if (code) { stop(); process.exit(code); } }));
