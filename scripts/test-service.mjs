#!/usr/bin/env node

import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findCargo } from "./build/cargo.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serviceRoot = join(repositoryRoot, "service");
const manifest = join(serviceRoot, "Cargo.toml");
const cargo = findCargo();
const environment = { ...process.env };
delete environment.NODE_ENV;

for (const args of [
  ["fmt", "--manifest-path", manifest, "--check"],
  [
    "clippy",
    "--manifest-path",
    manifest,
    "--locked",
    "--offline",
    "--all-targets",
    "--",
    "-D",
    "warnings",
  ],
  ["test", "--manifest-path", manifest, "--locked", "--offline"],
]) {
  await run(cargo, args);
}

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: serviceRoot,
      env: environment,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} failed with ${signal ?? `exit code ${code}`}`));
    });
  });
}
