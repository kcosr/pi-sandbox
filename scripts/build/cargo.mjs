import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function findCargo() {
  const candidates = [process.env.CARGO, join(homedir(), ".cargo/bin/cargo")];
  return candidates.find((path) => path && existsSync(path)) ?? "cargo";
}
