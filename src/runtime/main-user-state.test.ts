import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as PiCodingAgent from "@earendil-works/pi-coding-agent";
import type * as BuildLayoutModule from "../build-layout/index.js";
import type * as SessionRetentionModule from "./session-retention.js";
import { getAgentDir, main as piMain } from "@earendil-works/pi-coding-agent";
import { takeProgramResumeToken } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildLayout } from "../build-layout/index.js";
import { createPiSandboxExtension } from "../extension/index.js";
import { parseSandboxArguments } from "./config-arguments.js";
import { runPiSandbox, type ManagedMainOptions } from "./main.js";
import { createManagedModelRuntimeFactory } from "./model-runtime.js";
import { createSessionMaintenance } from "./session-retention.js";

vi.mock("@earendil-works/pi-coding-agent", async (original) => ({
  ...(await original<typeof PiCodingAgent>()),
  main: vi.fn(async () => {}),
}));
vi.mock("../build-layout/index.js", async (original) => {
  const actual = await original<typeof BuildLayoutModule>();
  return {
    ...actual,
    buildLayout: {
      ...actual.buildLayout,
      configuration: {
        source: "local",
        configDir: "/etc/pi-sandbox",
        configPath: "/etc/pi-sandbox/config.toml",
        defaultModelsPath: "/etc/pi-sandbox/models.json",
        allowConfigOverride: true,
      },
    },
  };
});
vi.mock("./model-runtime.js", () => ({
  validateManagedModelConfiguration: vi.fn(async () => {}),
  createManagedModelRuntimeFactory: vi.fn(() => () => Promise.resolve({})),
}));
vi.mock("../extension/index.js", () => ({
  createPiSandboxExtension: vi.fn(() => () => Promise.resolve()),
}));
vi.mock("./prerequisites.js", () => ({ assertExecutionPrerequisites: vi.fn(async () => {}) }));
vi.mock("../managed-extensions/registry.js", async () => {
  const [{ createManagedExtensionCatalog }, { default: git }] = await Promise.all([
    import("../managed-extensions/catalog.js"),
    import("../managed-extensions/git-clone/index.js"),
  ]);
  return {
    managedExtensionCatalog: createManagedExtensionCatalog([
      {
        manifest: {
          kind: "managed",
          apiVersion: 3,
          id: "git",
          version: git.version,
          toolNames: ["git_clone"],
          digests: { manifestSha256: "a".repeat(64), moduleSha256: "b".repeat(64) },
        },
        extension: git,
      },
    ]),
  };
});
vi.mock("./session-retention.js", async (original) => ({
  ...(await original<typeof SessionRetentionModule>()),
  createSessionMaintenance: vi.fn(() => () => Promise.resolve()),
}));

const directories: string[] = [];
afterEach(async () => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("managed user-state startup", () => {
  it.each([false, true])(
    "uses one explicit state root and restores the environment (startup failure %s)",
    async (fails) => {
      const directory = await mkdtemp(join(tmpdir(), "pi-state-startup-"));
      directories.push(directory);
      const state = join(directory, "state");
      const configuredState = join(directory, "configured-state");
      const ambientState = join(directory, "ambient-state");
      const policyPath = join(directory, "policy.toml");
      const modelsPath = join(directory, "models.json");
      await mkdir(state);
      // A user-state directory may contain hostile names; neither file is an administrative source.
      await writeFile(join(state, "config.toml"), "not valid policy");
      await writeFile(join(state, "models.json"), "not a catalog");
      const models = { providers: { fixture: { models: [{ id: "admin-model" }] } } };
      await writeFile(modelsPath, JSON.stringify(models));
      const template = await readFile(
        new URL("../../config/default/config.direct.toml", import.meta.url),
        "utf8",
      );
      await writeFile(
        policyPath,
        template
          .replace(
            'models_file = "/etc/pi-sandbox/models.json"',
            `models_file = ${JSON.stringify(modelsPath)}`,
          )
          .replace(
            "[environment.pi]",
            `[environment.pi]\nPI_CODING_AGENT_DIR = ${JSON.stringify(configuredState)}\nSTATE_FIXTURE = "administrative"`,
          )
          .replace("[audit.tools]", "[audit.tools]\ngit_clone = false") +
          '\n[extensions.git]\nallowed_hosts = ["example.invalid"]\nallowed_schemes = ["https"]\n\n[tools.git_clone]\nmode = "ask"\nsession_grant = "never"\n',
      );
      vi.stubEnv("PI_CODING_AGENT_DIR", ambientState);
      vi.stubEnv("STATE_FIXTURE", undefined);
      vi.stubEnv("OSC7577_TOKEN", "terminal-owner-fixture");
      const seen: string[] = [];
      const failure = new Error("interface fixture failed");
      vi.mocked(piMain).mockImplementation(async (_args, options) => {
        const managed = options as unknown as ManagedMainOptions;
        seen.push(getAgentDir());
        expect(process.env.STATE_FIXTURE).toBe("administrative");
        // Pi consumes the live token at main entry; pre-captured executor environments must not retain it.
        expect(takeProgramResumeToken()).toBe("terminal-owner-fixture");
        expect(process.env.OSC7577_TOKEN).toBeUndefined();
        await managed.beforeInterface();
        const dependencies = vi.mocked(createPiSandboxExtension).mock.calls.at(-1)![0];
        const request = {
          argv: [
            process.execPath,
            "-e",
            "process.stdout.write(JSON.stringify({ token: process.env.OSC7577_TOKEN ?? null, pi: process.env.STATE_FIXTURE ?? null }))",
          ] as const,
        };
        const directResult = await dependencies.executor.execute(request);
        const gitResult = await dependencies.hostExecutors!.git!.execute(request);
        expect(directResult.exitCode).toBe(0);
        expect(gitResult.exitCode).toBe(0);
        expect(JSON.parse(directResult.stdout.toString())).toEqual({ token: null, pi: null });
        expect(JSON.parse(gitResult.stdout.toString())).toEqual({ token: null, pi: null });
        await managed.createModelRuntime();
        expect(managed).toMatchObject({
          parseAgentDir: false,
          includeBuiltinTools: false,
          defaultCacheWarmingMode: "streaming",
          allowAuthMcpConfiguration: false,
          resumeCommandPrefix: [
            process.execPath,
            "--config",
            policyPath,
            "--workspace-mode",
            "host",
          ],
        });
        expect(
          managed.mapResumeFlags(["--no-extensions", "--no-builtin-tools", "--tools", "read"]),
        ).toEqual(["--tools", "read", "--disable-extension", "subagents"]);
        if (fails) throw failure;
      });
      const input = parseSandboxArguments(
        [
          "--config",
          policyPath,
          "--workspace-mode",
          "host",
          "--agent-dir",
          state,
          "--disable-extension",
          "subagents",
          "--mode",
          "rpc",
          "--system-prompt",
          "--agent-dir",
        ],
        buildLayout,
      );
      const pending = runPiSandbox(input);
      if (fails) await expect(pending).rejects.toBe(failure);
      else await pending;
      expect(seen).toEqual([state]);
      expect(vi.mocked(piMain).mock.calls[0]?.[0]).toEqual([
        "--offline",
        "--no-extensions",
        "--no-builtin-tools",
        "--mode",
        "rpc",
        "--system-prompt",
        "--agent-dir",
      ]);
      expect(createPiSandboxExtension).toHaveBeenCalledWith(
        expect.objectContaining({
          userStateDir: state,
          provenance: { source: "local", configPath: policyPath, modelsPath },
        }),
      );
      expect(createSessionMaintenance).toHaveBeenCalledWith(
        expect.objectContaining({ agentDir: state }),
      );
      expect(createManagedModelRuntimeFactory).toHaveBeenCalledWith({
        models,
        environment: { PI_CODING_AGENT_DIR: configuredState, STATE_FIXTURE: "administrative" },
        personalProviders: [],
      });
      expect(process.env.PI_CODING_AGENT_DIR).toBe(ambientState);
      expect(process.env.STATE_FIXTURE).toBeUndefined();
      expect(process.env.OSC7577_TOKEN).toBeUndefined();
    },
  );
});
