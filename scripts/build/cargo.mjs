import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";

const cargoBin = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin");

export function findCargo() {
  const candidates = [process.env.CARGO, join(cargoBin, "cargo")];
  return candidates.find((path) => path && existsSync(path)) ?? "cargo";
}

export function findRustup() {
  const tool = join(cargoBin, "rustup");
  return existsSync(tool) ? tool : "rustup";
}

// Keep installed Cargo subcommands discoverable after isolating CARGO_HOME.
export function cargoAuditPath(cargo) {
  const paths = [process.env.PATH, cargoBin];
  if (isAbsolute(cargo)) paths.push(dirname(cargo));
  return paths.filter(Boolean).join(delimiter);
}
