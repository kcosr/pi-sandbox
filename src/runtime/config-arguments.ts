import { isAbsolute, resolve } from "node:path";
import { homedir } from "node:os";

import { buildLayout, type CompiledLayout } from "../build-layout/index.js";
import { managedArguments, validateManagedArguments } from "./arguments.js";

export interface SandboxArguments {
  readonly configPath?: string;
  readonly piArgs: string[];
  readonly workspaceMode?: string;
  readonly listWorkspaceModes?: true;
  readonly agentDir?: string;
  readonly mcpCommand?: ManagedMcpCommand;
}

export interface ManagedMcpCommand {
  readonly action: "login" | "logout";
  readonly id: string;
}

const MODE_INCOMPATIBLE_ARGUMENTS = new Set([
  "--version",
  "--validate-installation",
  "--validate-service",
  "--validate-bootstrap",
  "--print-build-capabilities",
  "--pi-sandbox-internal-worker",
  "--pi-sandbox-internal-export-reader",
]);

/** Consume managed launch prefixes before Pi sees arguments. */
export function parseSandboxArguments(
  args: readonly string[],
  layout: Pick<CompiledLayout, "configuration"> = buildLayout,
  cwd?: string,
): SandboxArguments {
  const configuration = layout.configuration;
  const allowConfigOverride = configuration.source === "local" && configuration.allowConfigOverride;
  let configPath = configuration.source === "local" ? configuration.configPath : undefined;
  let piArgs = [...args];
  const first = args[0];
  if (first === "--config" || first?.startsWith("--config=") === true) {
    if (!allowConfigOverride) throw new Error("This build does not permit --config");
    const value = first === "--config" ? args[1] : first.slice("--config=".length);
    if (
      value === undefined ||
      value.length === 0 ||
      value.startsWith("-") ||
      value.includes("\0")
    ) {
      throw new Error("--config requires a TOML file path");
    }
    configPath = isAbsolute(value) ? resolve(value) : resolve(cwd ?? process.cwd(), value);
    piArgs = args.slice(first === "--config" ? 2 : 1);
  }
  let workspaceMode: string | undefined;
  const modePrefix = piArgs[0];
  if (modePrefix === "--workspace-mode" || modePrefix?.startsWith("--workspace-mode=") === true) {
    const value =
      modePrefix === "--workspace-mode" ? piArgs[1] : modePrefix.slice("--workspace-mode=".length);
    if (value === undefined || !/^[a-z][a-z0-9_-]{0,31}$/u.test(value))
      throw new Error("--workspace-mode requires a valid mode name");
    workspaceMode = value;
    piArgs = piArgs.slice(modePrefix === "--workspace-mode" ? 2 : 1);
  }
  let listWorkspaceModes: true | undefined;
  for (const [argument] of managedArguments(piArgs)) {
    if (argument === "--config" || argument.startsWith("--config=")) {
      throw new Error(
        allowConfigOverride
          ? "--config must appear once, before Pi arguments"
          : "This build does not permit --config",
      );
    }
    if (argument === "--workspace-mode" || argument.startsWith("--workspace-mode="))
      throw new Error(
        "--workspace-mode must appear once, after optional --config and before Pi arguments",
      );
    if (argument === "--list-workspace-modes" || argument.startsWith("--list-workspace-modes=")) {
      if (
        workspaceMode !== undefined ||
        piArgs.length !== 1 ||
        argument !== "--list-workspace-modes"
      )
        throw new Error("--list-workspace-modes accepts only an optional leading --config FILE");
      listWorkspaceModes = true;
    }
    if (workspaceMode !== undefined && MODE_INCOMPATIBLE_ARGUMENTS.has(argument))
      throw new Error(`--workspace-mode cannot be combined with ${argument}`);
  }
  let agentDir: string | undefined;
  const retainedArguments: string[] = [];
  let consumed = 0;
  for (const [argument, value] of managedArguments(piArgs)) {
    consumed += value === undefined ? 1 : 2;
    if (argument.startsWith("--agent-dir="))
      throw new Error("--agent-dir requires a separate directory argument");
    if (argument === "--agent-dir") {
      if (value === undefined || value.length === 0 || value.includes("\0"))
        throw new Error("--agent-dir requires a directory");
      const expanded =
        value === "~"
          ? homedir()
          : value.startsWith("~/")
            ? `${homedir()}${value.slice(1)}`
            : value;
      agentDir = resolve(cwd ?? process.cwd(), expanded);
    } else {
      retainedArguments.push(argument);
      if (value !== undefined) retainedArguments.push(value);
    }
  }
  retainedArguments.push(...piArgs.slice(consumed));
  // The state selector can precede a subcommand, just as in Pi's main entry point.
  const [command, action, id] = retainedArguments;
  let mcpCommand: ManagedMcpCommand | undefined;
  if (
    command === "mcp" &&
    (action === "login" || action === "logout") &&
    id !== undefined &&
    /^[a-z][a-z0-9_]{0,31}$/u.test(id) &&
    retainedArguments.length === 3
  ) {
    mcpCommand = { action, id };
  } else {
    validateManagedArguments(retainedArguments);
  }
  return {
    ...(configPath === undefined ? {} : { configPath }),
    piArgs: retainedArguments,
    ...(agentDir === undefined ? {} : { agentDir }),
    ...(workspaceMode === undefined ? {} : { workspaceMode }),
    ...(listWorkspaceModes === undefined ? {} : { listWorkspaceModes }),
    ...(mcpCommand === undefined ? {} : { mcpCommand }),
  };
}
