import { execFile } from "node:child_process";
import { hostname } from "node:os";
import { promisify } from "node:util";

async function macComputerName() {
  if (process.platform !== "darwin") return "";
  const { stdout } = await promisify(execFile)("/usr/sbin/scutil", ["--get", "ComputerName"], { timeout: 1500 });
  return stdout;
}

export function createComputerName(displayName?: string, readName = macComputerName, host = hostname) {
  async function resolve() {
    if (displayName?.trim()) return displayName.trim();
    try {
      const name = (await readName()).trim();
      if (name) return name;
    } catch { /* ComputerName may not be configured. */ }
    return host().replace(/\.local$/i, "");
  }
  // Share even the first in-flight lookup between authenticated requests.
  let cached: Promise<string> | undefined;
  return () => cached ??= resolve();
}
