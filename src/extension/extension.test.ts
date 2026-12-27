import { createTestAuditClient, FakeService } from "../service/fixture.test-support.js";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionToolContext,
  ToolDefinition,
  ToolRendererResolver,
  UserBashEvent,
  UserBashEventResult,
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { isManagedToolSelected } from "../runtime/arguments.js";

import {
  SUBAGENT_TOOL_NAMES,
  TOOL_NAMES,
  type SandboxConfig,
  type ToolName,
} from "../domain/index.js";
import type {
  HostCommandExecutor,
  HostCommandRequest,
} from "../../packages/sandbox-extension/src/runtime/host-command/index.js";
import {
  freezeExtensionConfig,
  type JsonObject,
  type ManagedExtensionInstance,
  type ManagedToolExecutionContext,
  type PiToolExtension,
} from "../managed-extensions/sdk.js";
import { SandboxExecutionError } from "../../packages/sandbox-extension/src/runtime/index.js";
import { createPiSandboxExtension } from "./index.js";
import { LINUX_TOOL_COMMANDS } from "../../packages/sandbox-extension/src/runtime/index.js";
import { AuditManager, type AuditClient, type AuditEvent } from "../audit/client.js";
import type { BashAnalysis, BashCommandAnalyzer } from "../permissions/bash/contracts.js";
import { createBashCommandAnalyzer } from "../permissions/bash/analyzer.js";
import type { CommandClassPolicy, SubjectPolicy } from "../permissions/index.js";
import type { SandboxExecutor } from "./types.js";
import gitCloneExtension from "../managed-extensions/git-clone/index.js";
import { instantiateManagedExtension } from "../managed-extensions/sdk.js";
import { entry, readerFixture } from "../exports/fixtures.test-support.js";

type Handler = (event: never, context: ExtensionContext) => unknown;
type CommandOptions = Parameters<ExtensionAPI["registerCommand"]>[1];

interface FakePi {
  readonly api: ExtensionAPI;
  readonly handlers: Map<string, Handler>;
  readonly tools: Map<string, ToolDefinition>;
  readonly commands: Map<string, CommandOptions>;
  readonly toolRenderers: ToolRendererResolver[];
  readonly activeTools: string[][];
}

interface HostEchoArguments extends JsonObject {
  readonly value: string;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function fakePi(settings: ReturnType<ExtensionAPI["getSettings"]> = {}): FakePi {
  const handlers = new Map<string, Handler>();
  const tools = new Map<string, ToolDefinition>();
  const commands = new Map<string, CommandOptions>();
  const toolRenderers: ToolRendererResolver[] = [];
  const activeTools: string[][] = [];
  const api = {
    on(name: string, handler: Handler) {
      handlers.set(name, handler);
      return () => {
        if (handlers.get(name) === handler) handlers.delete(name);
      };
    },
    registerTool(tool: ToolDefinition) {
      tools.set(tool.name, tool);
    },
    registerCommand(name: string, options: CommandOptions) {
      commands.set(name, options);
    },
    registerToolRenderer(resolver: ToolRendererResolver) {
      toolRenderers.push(resolver);
    },
    setActiveTools(names: string[]) {
      activeTools.push([...names]);
    },
    getSettings: () => settings,
    getActiveTools() {
      return [...(activeTools.at(-1) ?? [])];
    },
    getAllTools: () => [...tools.values()],
    getPendingNamespaces: () => [],
    exec: vi.fn(() =>
      Promise.resolve({ code: 0, stdout: "standard output", stderr: "", killed: false }),
    ),
  } as unknown as ExtensionAPI;
  return { api, handlers, tools, commands, toolRenderers, activeTools };
}

function config(
  overrides: Partial<Record<ToolName, "allow" | "ask" | "deny" | "disabled">> = {},
): SandboxConfig {
  return {
    configVersion: 18,
    skills: { directories: [] },
    exports: { enabled: false },
    codemode: { enabled: false, timeoutMs: 300000 },
    mcp: { servers: {} },
    sessions: { retentionDays: 0 },
    filesystem: { cwdWritable: true, deniedPaths: [], hiddenPaths: [] },
    audit: { enabled: false },

    execution: { backend: "bubblewrap" },

    network: { mode: "none" },
    environment: { pi: {}, sandbox: {}, extensions: {} },
    extensions: {},
    tools: Object.fromEntries(
      TOOL_NAMES.map((name) => [
        name,
        { mode: overrides[name] ?? "allow", sessionGrant: "never", audit: false },
      ]),
    ),
  };
}

function context(
  options: {
    readonly hasUI?: boolean;
    readonly select?: (title: string) => Promise<string | undefined>;
    readonly notify?: (message: string, type?: "info" | "warning" | "error") => void;
    readonly signal?: AbortSignal;
    readonly sessionFile?: string;
  } = {},
): ExtensionToolContext {
  return {
    cwd: "/work/project",
    sessionManager: {
      getSessionId: () => "pi-session-1",
      getSessionFile: () => options.sessionFile,
    },
    hasUI: options.hasUI ?? false,
    mode: "tui",
    signal: options.signal,
    tools: [],
    executeTool: () => Promise.reject(new Error("Unexpected nested tool execution in fixture")),
    ui: {
      theme: { fg: (_color: string, text: string) => text },
      select: options.select ?? (() => Promise.resolve(undefined)),
      notify: options.notify ?? (() => undefined),
    },
  } as unknown as ExtensionToolContext;
}

function fakeExecutor(): SandboxExecutor & {
  readonly calls: Array<{
    readonly argv: readonly string[];
    readonly stdin?: string | Uint8Array;
    readonly signal?: AbortSignal;
  }>;
} {
  const calls: Array<{
    readonly argv: readonly string[];
    readonly stdin?: string | Uint8Array;
    readonly signal?: AbortSignal;
  }> = [];
  return {
    cwd: "/work/project",
    home: "/run/pi-sandbox/home",
    commands: LINUX_TOOL_COMMANDS,
    calls,
    probe: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    execute(request, options) {
      calls.push({
        argv: request.argv,
        ...(request.stdin === undefined ? {} : { stdin: request.stdin }),
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      });
      const command = request.argv[0];
      let stdout = Buffer.alloc(0);
      const exitCode = 0;
      if (command === "/usr/bin/file") stdout = Buffer.from("text/plain\n");
      if (command === "/bin/cat") stdout = Buffer.from("old text\n");
      if (command === "/usr/bin/stat") {
        stdout = Buffer.from(
          request.argv.at(-1) === "/work/project" ? "directory\n" : "regular file\n",
        );
      }
      if (command === "/usr/bin/find") {
        stdout = Buffer.from(request.argv.includes("-type") ? "/work/project/a.ts\0" : "a.ts\0");
      }
      if (command === "/bin/bash") {
        stdout = Buffer.from(
          request.argv.includes("pi-sandbox-grep")
            ? "/work/project/a.ts\x001:match\n"
            : "shell output\n",
        );
        options?.onStdout?.(stdout);
      }
      const stderr =
        command === "/bin/bash" && request.argv.includes("pipefail")
          ? Buffer.from("PI_SANDBOX_TOTAL_LINES=2\nPI_SANDBOX_FIRST_LINE_BYTES=12\n")
          : Buffer.alloc(0);
      return Promise.resolve({ exitCode, signal: null, stdout, stderr });
    },
  };
}

function managedToolFixture(): {
  readonly instance: ManagedExtensionInstance;
  readonly calls: Array<{ readonly arguments_: unknown; readonly context: unknown }>;
} {
  const calls: Array<{ readonly arguments_: unknown; readonly context: unknown }> = [];
  const config = freezeExtensionConfig({ prefix: "managed" });
  const extension = {
    kind: "managed" as const,
    apiVersion: 3 as const,
    id: "example",
    version: "1.0.0",
    hostEnvironment: Object.freeze({ variables: Object.freeze([]) }),
    parseConfig: () => config,
    requiredHostExecutables: () => ["/usr/bin/example"],
    tools: [
      {
        name: "host_echo",
        label: "Host echo",
        description: "Echo through a managed host tool",
        diagnosticScope: "example.echo",
        parameters: {
          type: "object" as const,
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
        formatCall(arguments_: Readonly<Partial<HostEchoArguments>>) {
          return typeof arguments_.value === "string" ? arguments_.value : undefined;
        },
        async execute(
          arguments_: Readonly<HostEchoArguments>,
          context: ManagedToolExecutionContext,
        ) {
          calls.push({ arguments_, context });
          await context.host.execute({ argv: ["/usr/bin/example", arguments_.value ?? ""] });
          return {
            content: [{ type: "text" as const, text: arguments_.value ?? "" }],
            details: undefined,
          };
        },
      },
    ],
  };
  return {
    instance: Object.freeze({
      extension,
      config,
      hostEnvironment: extension.hostEnvironment,
      requiredHostExecutables: Object.freeze(["/usr/bin/example"]),
    }),
    calls,
  };
}

function configWithManagedTool(mode: "allow" | "ask" | "deny" | "disabled"): SandboxConfig {
  const base = config();
  return {
    ...base,
    extensions: {
      example: { id: "example", settings: { prefix: "managed" }, toolNames: ["host_echo"] },
    },
    tools: {
      ...base.tools,
      host_echo: { mode, sessionGrant: "never", audit: false },
    },
  };
}

function piToolFixture(): PiToolExtension {
  return Object.freeze({
    kind: "pi-tool",
    apiVersion: 3,
    id: "standard-example",
    version: "1.0.0",
    hostEnvironment: Object.freeze({ variables: Object.freeze([]) }),
    parseConfig: () => Object.freeze({}),
    requiredHostExecutables: () => Object.freeze([]),
    toolNames: Object.freeze(["standard_echo"]),
    factory(pi: ExtensionAPI) {
      pi.registerTool({
        name: "standard_echo",
        label: "Standard echo",
        description: "Execute a standard Pi extension tool",
        parameters: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
        async execute(_id: string, params: { value: string }) {
          const result = await pi.exec("/usr/bin/printf", ["%s", String(params.value)]);
          return { content: [{ type: "text", text: result.stdout }], details: undefined };
        },
      });
    },
  });
}

function configWithPiTool(mode: "allow" | "ask" | "deny" | "disabled"): SandboxConfig {
  const base = config();
  return {
    ...base,
    extensions: {
      "standard-example": {
        id: "standard-example",
        settings: {},
        toolNames: ["standard_echo"],
      },
    },
    tools: { ...base.tools, standard_echo: { mode, sessionGrant: "never", audit: false } },
  };
}

async function start(
  fake: FakePi,
  executor: SandboxExecutor,
  cfg = config(),
  activeTools?: readonly ToolName[],
): Promise<void> {
  await createPiSandboxExtension({
    cwd: "/work/project",
    provenance: {
      source: "local",
      configPath: "/etc/pi-sandbox/config.toml",
      modelsPath: "/etc/pi-sandbox/models.json",
    },
    workspaceSelection: { name: "host", source: "default" },
    userStateDir: "/home/test/.pi/agent",
    loadConfig: () => Promise.resolve(cfg),
    executionBackend: cfg.execution.backend,
    executor,
    ...(activeTools === undefined ? {} : { toolArguments: ["--tools", activeTools.join(",")] }),
  })(fake.api);
  await fake.handlers.get("session_start")?.(undefined as never, context());
}

async function executeTool(
  fake: FakePi,
  name: ToolName,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const tool = fake.tools.get(name);
  if (tool === undefined) throw new Error(`missing ${name}`);
  return tool.execute("call-1", input, signal, undefined, context());
}

describe("managed initial tool activation", () => {
  it("stops all managed execution when optional preferences cannot be loaded", async () => {
    const directory = await mkdtemp(join(tmpdir(), "managed-invalid-preferences-"));
    const path = join(directory, "extensions.json");
    const pi = fakePi();
    const executor = fakeExecutor();
    const probe = vi.spyOn(executor, "probe");
    const cfg: SandboxConfig = {
      ...config(),
      codemode: { enabled: true, timeoutMs: 1000 },
    };
    try {
      await writeFile(path, "invalid-secret-preferences");
      await createPiSandboxExtension({
        cwd: "/work/project",
        provenance: {
          source: "local",
          configPath: "/etc/pi-sandbox/config.toml",
          modelsPath: "/etc/pi-sandbox/models.json",
        },
        workspaceSelection: { name: "host", source: "default" },
        userStateDir: directory,
        loadConfig: () => Promise.resolve(cfg),
        executor,
        features: { config: cfg, servers: [], selected: () => true },
      })(pi.api);
      await expect(
        pi.handlers.get("session_start")!(undefined as never, context()),
      ).rejects.toThrow(new Error(`Invalid user extension preferences at ${JSON.stringify(path)}`));
      expect(probe).not.toHaveBeenCalled();
      expect(pi.commands.has("extensions")).toBe(false);
      expect(pi.tools.has("read")).toBe(false);
      await expect(executeTool(pi, "codemode", { code: "text(1)" })).rejects.toThrow(
        "Code mode unavailable",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("toggles optional tools and guidance, persists choices, and blocks a stale call awaiting approval", async () => {
    const directory = await mkdtemp(join(tmpdir(), "managed-optional-"));
    const cfg: SandboxConfig = {
      ...configWithPiTool("ask"),
      extensionGuidance: {
        "standard-example": "Company tool guidance.",
        subagents: "Do not show this.",
      },
    };
    const create = async (args: string[] = []) => {
      const pi = fakePi();
      await createPiSandboxExtension({
        cwd: "/work/project",
        provenance: {
          source: "local",
          configPath: "/etc/pi-sandbox/config.toml",
          modelsPath: "/etc/pi-sandbox/models.json",
        },
        workspaceSelection: { name: "host", source: "default" },
        userStateDir: directory,
        loadConfig: () => Promise.resolve(cfg),
        executor: fakeExecutor(),
        piToolExtensions: [piToolFixture()],
        toolArguments: args,
      })(pi.api);
      await pi.handlers.get("session_start")!(undefined as never, context());
      return pi;
    };
    const guidance = (pi: FakePi) => {
      const sections: Record<string, string> = { pi_sandbox_extension_guidance: "stale" };
      pi.handlers.get("before_agent_start")!(
        { systemPromptOptions: { sections } } as never,
        context(),
      );
      return sections.pi_sandbox_extension_guidance;
    };
    const command = (pi: FakePi, args: string) =>
      pi.commands.get("extensions")!.handler(args, context() as never);
    try {
      const pi = await create();
      const executionSpy = vi.spyOn(pi.api, "exec");
      expect(guidance(pi)).toBe("Company tool guidance.");
      const staleTool = pi.tools.get("standard_echo")!;
      const approval = deferred<string | undefined>();
      const entered = deferred<void>();
      const call = staleTool.execute(
        "waiting",
        { value: "test" },
        undefined,
        undefined,
        context({
          hasUI: true,
          select: () => {
            entered.resolve();
            return approval.promise;
          },
        }),
      );
      await entered.promise;
      await command(pi, "disable standard-example");
      expect(pi.tools.get("standard_echo")!.exposure).toBe("hidden");
      expect(pi.api.getActiveTools()).not.toContain("standard_echo");
      expect(guidance(pi)).toBeUndefined();
      approval.resolve("Allow once");
      await expect(call).rejects.toThrow("Optional extension is disabled");
      await expect(
        staleTool.execute("stale", { value: "test" }, undefined, undefined, context()),
      ).rejects.toThrow("Optional extension is disabled");
      expect(executionSpy).not.toHaveBeenCalled();
      expect((await create()).tools.get("standard_echo")!.exposure).toBe("hidden");
      const overridden = await create(["--enable-extension", "standard-example"]);
      expect(overridden.api.getActiveTools()).toContain("standard_echo");
      await command(pi, "enable standard-example");
      expect(pi.api.getActiveTools()).toContain("standard_echo");
      expect(guidance(pi)).toBe("Company tool guidance.");
      pi.api.setActiveTools(["read"]);
      expect(guidance(pi)).toBeUndefined();
      await command(pi, "disable standard-example");
      await command(pi, "enable standard-example");
      expect(pi.api.getActiveTools()).toEqual(["read"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("shares one management grant, audits actual operations, and disposes child lifecycle hooks", async () => {
    const directory = await mkdtemp(join(tmpdir(), "managed-child-lifecycle-"));
    const pi = fakePi();
    Object.assign(pi.api, { appendEntry: vi.fn() });
    const events: AuditEvent[] = [];
    const prompts: string[] = [];
    const cfg: SandboxConfig = {
      ...config(),
      subagents: { enabled: true, maxConcurrent: 4, maxTotal: 32 },
      audit: { enabled: true },
      tools: {
        ...config().tools,
        subagents: { mode: "ask", sessionGrant: "offer", audit: true },
      },
    };
    const ctx = context({
      hasUI: true,
      select: (title) => {
        prompts.push(title);
        return Promise.resolve("Allow for session");
      },
    });
    Object.assign(ctx, { isProjectTrusted: () => false, isIdle: () => true });
    Object.assign(ctx.sessionManager, { getEntries: () => [] });
    Object.assign(ctx.ui, { setStatus: vi.fn() });
    try {
      await createPiSandboxExtension({
        cwd: "/work/project",
        provenance: {
          source: "local",
          configPath: "/etc/pi-sandbox/config.toml",
          modelsPath: "/etc/pi-sandbox/models.json",
        },
        workspaceSelection: { name: "host", source: "default" },
        userStateDir: directory,
        loadConfig: () => Promise.resolve(cfg),
        executor: fakeExecutor(),
        getModelRuntime: () => ({}) as ModelRuntime,
        auditClient: createTestAuditClient((event) => {
          events.push(event);
          return Promise.resolve();
        }),
        features: { config: cfg, servers: [], selected: () => true },
      })(pi.api);
      await pi.handlers.get("session_start")!(undefined as never, ctx);
      for (const name of SUBAGENT_TOOL_NAMES) expect(pi.tools.has(name)).toBe(true);
      expect(pi.tools.has("subagents")).toBe(false);
      expect(pi.activeTools.at(-1)).not.toContain("subagents");
      expect(pi.commands.has("subagents-rpc")).toBe(true);
      for (const name of [
        "inspect_agent",
        "spawn_agent",
        "steer_agent",
        "resume_agent",
        "cancel_agent",
      ]) {
        await pi.tools
          .get(name)!
          .execute(
            `call-${name}`,
            name === "spawn_agent"
              ? { task: "Review" }
              : name === "resume_agent" || name === "steer_agent"
                ? { id: "missing", message: "Continue" }
                : name === "inspect_agent"
                  ? { id: "missing", view: "result" }
                  : { id: "missing" },
            undefined,
            undefined,
            ctx,
          );
      }
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("Allow inspect_agent:");
      expect(prompts[0]).toContain("all subagent management operations");
      expect(
        events
          .filter((event) => event.event === "tool_execution_intent")
          .map((event) => event.tool),
      ).toEqual(["inspect_agent", "spawn_agent", "steer_agent", "resume_agent", "cancel_agent"]);
      expect(
        events
          .filter((event) => event.event === "tool_execution_intent")
          .slice(1)
          .every((event) => event.approval_source === "session_grant"),
      ).toBe(true);
      expect(events.some((event) => event.tool === "subagents")).toBe(false);
      await pi.handlers.get("session_shutdown")!(undefined as never, ctx);
      expect(pi.handlers.has("agent_settled")).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    { mode: "disabled" as const, args: [], expected: [] },
    { mode: "deny" as const, args: ["--tools", "inspect_agent"], expected: ["inspect_agent"] },
    {
      mode: "allow" as const,
      args: ["--exclude-tools", "spawn_agent"],
      expected: ["steer_agent", "cancel_agent", "resume_agent", "inspect_agent"],
    },
    { mode: "allow" as const, args: ["--no-tools"], expected: [] },
    { mode: "allow" as const, args: ["--tools", "subagents"], expected: [] },
  ])(
    "expands the management group without overriding tool selection: $mode $args",
    async ({ mode, args, expected }) => {
      const directory = await mkdtemp(join(tmpdir(), "managed-child-selection-"));
      const pi = fakePi();
      Object.assign(pi.api, { appendEntry: vi.fn() });
      const cfg: SandboxConfig = {
        ...config(),
        subagents: { enabled: true, maxConcurrent: 4, maxTotal: 32 },
        tools: { ...config().tools, subagents: { mode, sessionGrant: "never", audit: false } },
      };
      const ctx = context();
      Object.assign(ctx, { isProjectTrusted: () => false, isIdle: () => true });
      Object.assign(ctx.sessionManager, { getEntries: () => [] });
      Object.assign(ctx.ui, { setStatus: vi.fn() });
      try {
        await createPiSandboxExtension({
          cwd: "/work/project",
          provenance: {
            source: "local",
            configPath: "/etc/pi-sandbox/config.toml",
            modelsPath: "/etc/pi-sandbox/models.json",
          },
          workspaceSelection: { name: "host", source: "default" },
          userStateDir: directory,
          loadConfig: () => Promise.resolve(cfg),
          executor: fakeExecutor(),
          getModelRuntime: () => ({}) as ModelRuntime,
          toolArguments: args,
          features: {
            config: cfg,
            servers: [],
            selected: (name) => isManagedToolSelected(args, name),
          },
        })(pi.api);
        await pi.handlers.get("session_start")!(undefined as never, ctx);
        expect(SUBAGENT_TOOL_NAMES.filter((name) => pi.tools.has(name))).toEqual(expected);
        expect(pi.tools.has("subagents")).toBe(false);
        if (mode === "deny")
          for (const inspectArgs of [
            { id: "missing" },
            { id: "missing", view: "result", cursor: "v1:task:10" },
          ])
            await expect(
              pi.tools
                .get("inspect_agent")!
                .execute("call", inspectArgs, undefined, undefined, ctx),
            ).rejects.toThrow("Pi Sandbox denied inspect_agent: policy_denied");
        await pi.handlers.get("session_shutdown")!(undefined as never, ctx);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
  async function activate(
    settings: ReturnType<ExtensionAPI["getSettings"]> = {},
    args: readonly string[] = [],
    enabled = true,
    policies: Parameters<typeof config>[0] = {},
  ): Promise<FakePi> {
    const pi = fakePi(settings);
    const cfg = { ...config(policies), codemode: { enabled, timeoutMs: 1000 } };
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(cfg),
      executor: fakeExecutor(),
      toolArguments: args,
      features: { config: cfg, servers: [], selected: (name) => isManagedToolSelected(args, name) },
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, context());
    return pi;
  }

  it("registers an administrator-enabled codemode without activating it by default", async () => {
    const pi = await activate();
    expect(pi.activeTools.at(-1)).toEqual(TOOL_NAMES);
    expect(pi.tools.get("codemode")).toMatchObject({
      defaultActive: false,
      exposure: "model-only",
    });
    expect(pi.commands.has("codemode")).toBe(false);
  });

  it("discovers and calls a tool that arrives while a Code Mode script is running", async () => {
    const pi = await activate({}, ["--tools", "+codemode"]);
    const ready = deferred<void>();
    const namespace = { name: "mcp__docs", description: "Documentation" };
    pi.api.getPendingNamespaces = () => [{ namespace, ready: ready.promise }];
    const tool = pi.tools.get("codemode")!;
    expect(tool.reachesTools!({ code: "await tools.mcp__docs__search({})" })).toEqual([]);
    const tools = [{ name: "connect", description: "Connect", parameters: { type: "object" } }];
    const search = {
      name: "mcp__docs__search",
      description: "Search",
      parameters: { type: "object" },
      namespace,
    };
    const called: string[] = [];
    const ctx = {
      ...context(),
      sessionManager: { ...context().sessionManager, getBranch: () => [] },
      tools,
      executeTool(name: string) {
        called.push(name);
        if (name === "connect") {
          tools.push(search);
          ready.resolve();
        }
        return Promise.resolve({
          toolCall: { id: name },
          result: { content: [{ type: "text", text: "result " + name }] },
          isError: false,
        });
      },
    } as unknown as ExtensionToolContext;
    const result = await tool.execute(
      "script",
      {
        code: 'const search = tools.mcp.docs.search({}); await tools.connect({}); return [await search, await api("mcp__docs")];',
      },
      undefined,
      undefined,
      ctx,
    );
    expect(called).toEqual(["connect", search.name]);
    const output = JSON.stringify(result.content);
    expect(output).toContain("result mcp__docs__search");
    expect(output).toContain("Search");
    await pi.handlers.get("session_shutdown")?.(undefined as never, context());
  });

  it.each([
    { defaults: ["+codemode"], active: [...TOOL_NAMES, "codemode"] },
    { defaults: ["+codemode", "-codemode"], active: TOOL_NAMES },
    { defaults: ["codemode", "read"], active: ["read", "codemode"] },
    { defaults: [], active: [] },
  ])("applies the initial defaultTools setting $defaults", async ({ defaults, active }) => {
    const pi = await activate({ defaultTools: defaults });
    expect(pi.activeTools.at(-1)).toEqual(active);
  });

  it("uses Pi's global/project defaultTools merge instead of reading an independent settings file", async () => {
    const settings = SettingsManager.fromStorage({
      withLock(scope, read) {
        read(
          JSON.stringify({
            defaultTools: scope === "global" ? ["read", "write"] : ["-write", "+codemode"],
          }),
        );
      },
    });
    const pi = await activate(settings.getSettings());
    expect(pi.activeTools.at(-1)).toEqual(["read", "codemode"]);
  });

  it("allows an explicit CLI selection and treats CLI exclusions as an availability ceiling", async () => {
    const included = await activate({ defaultTools: ["read"] }, ["--tools", "read,codemode"]);
    expect(included.activeTools.at(-1)).toEqual(["read", "codemode"]);
    for (const args of [
      ["--tools", "read"],
      ["--tools", "+codemode,-codemode"],
      ["--exclude-tools", "codemode"],
      ["--no-tools"],
    ]) {
      const pi = await activate({ defaultTools: ["+codemode"] }, args);
      expect(pi.activeTools.at(-1)).not.toContain("codemode");
      expect(pi.tools.get("codemode")?.exposure).toBe("hidden");
      await expect(executeTool(pi, "codemode", { code: "text(1)" })).rejects.toThrow(
        "Code mode unavailable",
      );
    }
  });

  it("cannot activate administrator-disabled codemode through settings or CLI", async () => {
    const pi = await activate({ defaultTools: ["+codemode"] }, ["--tools", "read,codemode"], false);
    expect(pi.tools.has("codemode")).toBe(false);
    expect(pi.activeTools.at(-1)).toEqual(["read"]);
  });

  it("adds code mode and removes Bash without deactivating other effective tools", async () => {
    const pi = await activate({}, ["--tools", "+codemode,-bash"]);
    expect(pi.tools.has("bash")).toBe(false);
    expect(pi.activeTools.at(-1)).toEqual([
      ...TOOL_NAMES.filter((name) => name !== "bash"),
      "codemode",
    ]);
    const withDefaults = await activate({ defaultTools: ["read", "bash"] }, [
      "-t",
      "+codemode,-bash",
    ]);
    expect(withDefaults.activeTools.at(-1)).toEqual(["read", "codemode"]);
  });

  it("enforces final CLI removals at registration while retaining the effective policy ceiling", async () => {
    const removed = await activate({}, ["-t", "+bash,-bash"]);
    expect(removed.tools.has("bash")).toBe(false);
    const restored = await activate({}, ["-t", "-bash,+bash"]);
    expect(restored.tools.has("bash")).toBe(true);
    expect(restored.activeTools.at(-1)).toContain("bash");
    const disabled = await activate({}, ["-t", "-bash,+bash"], true, { bash: "disabled" });
    expect(disabled.tools.has("bash")).toBe(false);
    const toolLess = await activate({}, ["--no-tools", "-t", "+read,+bash"]);
    for (const name of TOOL_NAMES) expect(toolLess.tools.has(name)).toBe(false);
    expect(toolLess.activeTools.at(-1)).toEqual([]);
  });

  it("keeps disabled, deny, and ask policies authoritative over additive selection", async () => {
    const pi = await activate({}, ["-t", "+codemode,+edit,+write,+bash"], false, {
      edit: "disabled",
      write: "ask",
      bash: "deny",
    });
    expect(pi.tools.has("codemode")).toBe(false);
    expect(pi.tools.has("edit")).toBe(false);
    expect(pi.activeTools.at(-1)).not.toContain("edit");
    expect(pi.activeTools.at(-1)).toContain("write");
    expect(pi.activeTools.at(-1)).toContain("bash");
    await expect(executeTool(pi, "write", { path: "file", content: "text" })).rejects.toThrow(
      "no_ui",
    );
    await expect(executeTool(pi, "bash", { command: "true" })).rejects.toThrow("policy_denied");
  });

  it.each(["user", "custom"] as const)(
    "updates %s run guidance without replacing prompt content",
    async (messageType) => {
      const pi = await activate();
      const sections: Record<string, string> = { custom_section: "Keep this section" };
      const options = {
        sections,
        customPrompt: "User replacement prompt",
        appendSystemPrompt: "User appended prompt",
      };
      const startingMessage =
        messageType === "user"
          ? { messageType, prompt: "User prompt", images: [] }
          : { messageType, message: { customType: "fixture", content: "Continue", display: true } };
      const runHook = () =>
        pi.handlers.get("before_agent_start")?.(
          { ...startingMessage, systemPromptOptions: options } as never,
          context(),
        );
      await runHook();
      expect(sections.pi_sandbox_tool_guidance).toBeUndefined();
      const environment = sections.pi_sandbox_environment;
      expect(environment).toContain(
        'Tool home: $HOME in Bash and ~ in tool paths resolve to "/run/pi-sandbox/home".',
      );
      pi.api.setActiveTools(["read", "bash", "codemode"]);
      await runHook();
      const guidance = sections.pi_sandbox_tool_guidance;
      expect(guidance).toContain("Prefer dedicated tools");
      expect(guidance).toContain("Use Bash");
      await runHook();
      expect(sections.pi_sandbox_tool_guidance).toBe(guidance);
      pi.api.setActiveTools(["read", "codemode"]);
      await runHook();
      expect(sections.pi_sandbox_tool_guidance).toContain("Prefer dedicated tools");
      expect(sections.pi_sandbox_tool_guidance).not.toContain("Bash");
      pi.api.setActiveTools(["read", "bash"]);
      await runHook();
      expect(options).toEqual({
        sections: { custom_section: "Keep this section", pi_sandbox_environment: environment },
        customPrompt: "User replacement prompt",
        appendSystemPrompt: "User appended prompt",
      });
    },
  );
});

describe("managed environment prompt lifecycle", () => {
  it("removes stale direct-mode context without reading executor home", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    const home = vi.fn((): never => {
      throw new Error("direct-mode prompt must not inspect executor home");
    });
    Object.defineProperty(executor, "home", { get: home });
    const cfg = {
      ...config(),
      execution: { backend: "direct" as const },
      network: { mode: "host" as const },
    };
    await start(pi, executor, cfg);
    const options = {
      sections: { pi_sandbox_environment: "Stale sandbox context", unrelated: "Keep this" },
      customPrompt: "Custom prompt",
    };
    await pi.handlers.get("before_agent_start")?.(
      { systemPromptOptions: options } as never,
      context(),
    );
    expect(options).toEqual({
      sections: { unrelated: "Keep this" },
      customPrompt: "Custom prompt",
    });
    expect(home).not.toHaveBeenCalled();
  });

  it("uses initialized executor metadata without tool calls and removes stale shutdown context", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    const execute = vi.spyOn(executor, "execute");
    const probe = vi.spyOn(executor, "probe");
    const hostExecute = vi.spyOn(pi.api, "exec");
    let home = "/run/pi-sandbox/home";
    Object.defineProperty(executor, "home", { get: () => home });
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/unrelated/pi-state",
      loadConfig: () => Promise.resolve(config()),
      accountHome: "/home/alice",
      executor,
    })(pi.api);
    const sections = {
      pi_sandbox_environment: "Stale environment",
      unrelated: "Keep this",
    } as Record<string, string>;
    const options = {
      sections,
      customPrompt: "Custom prompt",
      appendSystemPrompt: "Appended prompt",
    };
    const run = () =>
      pi.handlers.get("before_agent_start")?.({ systemPromptOptions: options } as never, context());
    await run();
    expect(sections.pi_sandbox_environment).toBeUndefined();
    await pi.handlers.get("session_start")?.(undefined as never, context());
    probe.mockClear();
    await run();
    expect(sections.pi_sandbox_environment).toContain('OS account home: "/home/alice".');
    expect(sections.pi_sandbox_environment).not.toContain("/unrelated/pi-state");
    home = "/different/tool/home";
    await run();
    expect(sections.pi_sandbox_environment).toContain('resolve to "/different/tool/home"');
    expect(sections.pi_sandbox_environment).not.toContain("/run/pi-sandbox/home");
    expect(probe).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(hostExecute).not.toHaveBeenCalled();
    expect(Object.keys(sections)).toEqual(["unrelated", "pi_sandbox_environment"]);
    await pi.handlers.get("session_shutdown")?.(undefined as never, context());
    await run();
    expect(options).toEqual({
      sections: { unrelated: "Keep this" },
      customPrompt: "Custom prompt",
      appendSystemPrompt: "Appended prompt",
    });
  });
});

describe("Pi Sandbox extension", () => {
  it("audits the configured scratch target before denial without exposing import authority", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    const settings = gitCloneExtension.parseConfig({
      allowed_hosts: ["example.invalid"],
      allowed_schemes: ["https"],
      destination: "sandbox_home",
    });
    const instance = instantiateManagedExtension(gitCloneExtension, settings);
    const base = config();
    const cfg: SandboxConfig = {
      ...base,
      audit: { enabled: true },
      extensions: { git: { id: "git", settings, toolNames: ["git_clone"] } },
      tools: { ...base.tools, git_clone: { mode: "deny", sessionGrant: "never", audit: true } },
    };
    const events: AuditEvent[] = [];
    const getImportTarget = vi.fn(() => undefined);
    const host = { cwd: executor.cwd, execute: vi.fn(), close: async () => {} };
    await createPiSandboxExtension({
      cwd: executor.cwd,
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(cfg),
      executor,
      getImportTarget,
      managedExtensions: [instance],
      hostExecutors: { git: host },
      auditClient: createTestAuditClient((event) => {
        events.push(event);
        return Promise.resolve();
      }),
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, context());
    await expect(
      executeTool(pi, "git_clone", { repository: "https://example.invalid/team/widget.git" }),
    ).rejects.toThrow("denied");
    expect(events.find((event) => event.event === "tool_requested")).toMatchObject({
      tool: "git_clone",
      boundary: "host",
      path: "/run/pi-sandbox/home/repos/widget",
      repository: "https://example.invalid/team/widget.git",
    });
    expect(getImportTarget).not.toHaveBeenCalled();
    expect(host.execute).not.toHaveBeenCalled();
  });

  async function loggedExtension(
    options: {
      config?: SandboxConfig;
      failEvent?: AuditEvent["event"];
      managed?: boolean;
      compiled?: boolean;
    } = {},
  ) {
    const pi = fakePi();
    const executor = fakeExecutor();
    const events: AuditEvent[] = [];
    const auditClient: AuditClient = createTestAuditClient(async (event) => {
      events.push(event);
      if (event.event === options.failEvent)
        return Promise.reject(new Error("collector unavailable"));
      return Promise.resolve();
    });
    const base =
      options.config ??
      (options.managed
        ? configWithManagedTool("allow")
        : options.compiled
          ? configWithPiTool("allow")
          : config());
    const cfg = {
      ...base,
      audit: { enabled: true as const },
      tools: Object.fromEntries(
        Object.entries(base.tools).map(([name, policy]) => [
          name,
          { ...policy, audit: name !== "read" },
        ]),
      ),
    };
    const managed = managedToolFixture();
    const host = {
      cwd: "/work/project",
      close: async () => {},
      execute: vi.fn(() =>
        Promise.resolve({
          exitCode: 0,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
        }),
      ),
    };
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(cfg),
      executor,
      auditClient,
      ...(options.managed
        ? { managedExtensions: [managed.instance], hostExecutors: { example: host } }
        : {}),
      ...(options.compiled ? { piToolExtensions: [piToolFixture()] } : {}),
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, context());
    return { pi, executor, events, managed, host };
  }

  it("logs model write targets and decisions without contents while excluding read and human shell", async () => {
    const { pi, events } = await loggedExtension();
    await executeTool(pi, "write", { path: "note.txt", content: "PRIVATE CONTENT" });
    expect(events.map((event) => event.event)).toEqual([
      "session_started",
      "tool_requested",
      "tool_execution_intent",
      "tool_completed",
    ]);
    expect(events[0]).toMatchObject({ pi_session_id: "pi-session-1", cwd: "/work/project" });
    expect(events.at(-1)).toMatchObject({
      invocation_id: "call-1",
      tool: "write",
      path: "/work/project/note.txt",
      boundary: "bubblewrap",
      approval_source: "policy",
      outcome: "success",
    });
    expect(JSON.stringify(events)).not.toContain("PRIVATE CONTENT");
    await executeTool(pi, "read", { path: "note.txt" });
    await pi.handlers.get("user_bash")?.(
      { type: "user_bash", command: "echo human" } as never,
      context(),
    );
    expect(events).toHaveLength(4);
    await pi.handlers.get("session_shutdown")?.(undefined as never, context());
    expect(events.at(-1)?.event).toBe("session_ended");
  });

  it("logs denied calls without dispatching them", async () => {
    const { pi, events, executor } = await loggedExtension({ config: config({ write: "deny" }) });
    await expect(
      executeTool(pi, "write", { path: "note.txt", content: "private" }),
    ).rejects.toThrow("denied");
    expect(executor.calls).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({
      event: "tool_denied",
      reason: "policy_denied",
      path: "/work/project/note.txt",
    });
  });

  it("blocks effects on intent submission failure and never retries a completed effect", async () => {
    const before = await loggedExtension({ failEvent: "tool_execution_intent" });
    await expect(
      executeTool(before.pi, "write", { path: "note.txt", content: "private" }),
    ).rejects.toThrow("auditing is unavailable");
    expect(before.executor.calls).toHaveLength(0);
    const after = await loggedExtension({ failEvent: "tool_completed" });
    await expect(
      executeTool(after.pi, "write", { path: "note.txt", content: "private" }),
    ).rejects.toThrow("auditing is unavailable");
    const calls = after.executor.calls.length;
    expect(calls).toBeGreaterThan(0);
    await expect(
      executeTool(after.pi, "write", { path: "other.txt", content: "private" }),
    ).rejects.toThrow("auditing is unavailable");
    expect(after.executor.calls).toHaveLength(calls);
    expect(after.events.filter((event) => event.event === "tool_completed")).toHaveLength(1);
  });

  it("logs managed and compiled Pi tools at their actual host boundary", async () => {
    const managed = await loggedExtension({ managed: true });
    await executeTool(managed.pi, "host_echo", { value: "private payload" });
    expect(managed.events.at(-1)).toMatchObject({
      tool: "host_echo",
      extension: "example",
      boundary: "host",
      outcome: "success",
    });
    expect(JSON.stringify(managed.events)).not.toContain("private payload");
    const compiled = await loggedExtension({ compiled: true });
    await executeTool(compiled.pi, "standard_echo", { value: "private payload" });
    expect(compiled.events.at(-1)).toMatchObject({
      tool: "standard_echo",
      extension: "standard-example",
      boundary: "host",
      outcome: "success",
    });
  });

  it("records bounded Bash commands and typed timeout outcomes without output", async () => {
    const { pi, events, executor } = await loggedExtension();
    executor.execute = vi.fn(() => Promise.reject(new SandboxExecutionError("sandbox_timeout")));
    await expect(executeTool(pi, "bash", { command: "echo hello\n".repeat(1000) })).rejects.toThrow(
      "sandbox_timeout",
    );
    const event = events.at(-1)!;
    expect(event).toMatchObject({ outcome: "timeout", command_truncated: true });
    expect(Buffer.byteLength(JSON.stringify(event.command)) - 2).toBeLessThanOrEqual(4096);
  });

  it("registers standard Pi tool extensions through the same tool policy", async () => {
    const pi = fakePi();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(configWithPiTool("allow")),
      executor: fakeExecutor(),
      piToolExtensions: [piToolFixture()],
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, context());
    expect(pi.activeTools.at(-1)).toContain("standard_echo");
    await expect(executeTool(pi, "standard_echo", { value: "ok" })).resolves.toMatchObject({
      content: [{ type: "text", text: "standard output" }],
    });

    const denied = fakePi();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(configWithPiTool("deny")),
      executor: fakeExecutor(),
      piToolExtensions: [piToolFixture()],
    })(denied.api);
    await denied.handlers.get("session_start")?.(undefined as never, context());
    await expect(executeTool(denied, "standard_echo", { value: "no" })).rejects.toThrow(
      "Pi Sandbox denied standard_echo",
    );

    const disabled = fakePi();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(configWithPiTool("disabled")),
      executor: fakeExecutor(),
      piToolExtensions: [piToolFixture()],
    })(disabled.api);
    await disabled.handlers.get("session_start")?.(undefined as never, context());
    expect(disabled.tools.has("standard_echo")).toBe(false);
  });

  it("rejects undeclared Pi tool registrations and non-tool extension APIs", async () => {
    const mismatch = { ...piToolFixture(), toolNames: ["different"] } satisfies PiToolExtension;
    const pi = fakePi();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(configWithPiTool("allow")),
      executor: fakeExecutor(),
      piToolExtensions: [mismatch],
    })(pi.api);
    await expect(pi.handlers.get("session_start")?.(undefined as never, context())).rejects.toThrow(
      "registered [standard_echo] but declared [different]",
    );

    const unsupported = {
      ...piToolFixture(),
      factory(api: ExtensionAPI) {
        api.on("session_start", () => undefined);
      },
    } satisfies PiToolExtension;
    const second = fakePi();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(configWithPiTool("allow")),
      executor: fakeExecutor(),
      piToolExtensions: [unsupported],
    })(second.api);
    await expect(
      second.handlers.get("session_start")?.(undefined as never, context()),
    ).rejects.toThrow("unsupported ExtensionAPI member on");
  });

  it("registers managed tools through the same approval snapshot and host-only context", async () => {
    const pi = fakePi();
    const sandbox = fakeExecutor();
    const fixture = managedToolFixture();
    const hostCalls: Array<readonly string[]> = [];
    const host = {
      cwd: "/work/project",
      execute: vi.fn((request: HostCommandRequest) => {
        hostCalls.push(request.argv);
        return Promise.resolve({
          exitCode: 0,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
        });
      }),
      close: vi.fn(() => Promise.resolve()),
    } satisfies HostCommandExecutor;
    let release!: () => void;
    const prompt = new Promise<void>((resolve) => {
      release = resolve;
    });
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(configWithManagedTool("ask")),
      executor: sandbox,
      managedExtensions: [fixture.instance],
      hostExecutors: { example: host },
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, context());
    expect(pi.activeTools.at(-1)).toContain("host_echo");
    const managedTool = pi.tools.get("host_echo");
    const renderer = managedTool?.renderCall;
    if (renderer === undefined) throw new Error("managed tool call renderer is missing");
    const theme = {
      fg: (_color: string, text: string) => text,
      bold: (text: string) => text,
    } as Parameters<typeof renderer>[1];
    const renderCall = (value: string) =>
      renderer({ value }, theme, { lastComponent: undefined } as Parameters<typeof renderer>[2])
        .render(2_000)[0]
        ?.trimEnd();
    expect(renderCall("visible summary")).toBe("host_echo visible summary");
    expect(renderCall("hidden\nsummary")).toBe("host_echo");
    expect(renderCall("hidden\u009b31msummary")).toBe("host_echo");
    expect(renderCall("hidden\u009dsummary")).toBe("host_echo");
    expect(renderCall("x".repeat(1_025))).toBe("host_echo");

    const input = { value: "approved" };
    const operation = managedTool?.execute(
      "call",
      input,
      undefined,
      undefined,
      context({
        hasUI: true,
        select: async () => {
          await prompt;
          return "Allow once";
        },
      }),
    );
    input.value = "changed";
    release();
    await operation;

    expect(hostCalls).toEqual([["/usr/bin/example", "approved"]]);
    expect(sandbox.calls).toHaveLength(0);
    const invocation = fixture.calls[0];
    expect(invocation?.arguments_).toEqual({ value: "approved" });
    expect(Object.isFrozen(invocation?.arguments_)).toBe(true);
    expect(invocation?.context).toMatchObject({
      cwd: "/work/project",
      config: { prefix: "managed" },
    });
    expect(Object.keys(invocation?.context ?? {}).sort()).toEqual([
      "config",
      "cwd",
      "host",
      "signal",
    ]);
    expect(
      ((invocation?.context as { host: object }).host as { close?: unknown }).close,
    ).toBeUndefined();
  });

  it("denies a managed tool before requiring a host executor", async () => {
    const pi = fakePi();
    const fixture = managedToolFixture();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(configWithManagedTool("deny")),
      executor: fakeExecutor(),
      managedExtensions: [fixture.instance],
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, context());

    await expect(executeTool(pi, "host_echo", { value: "blocked" })).rejects.toThrow(
      "policy_denied",
    );
    expect(fixture.calls).toHaveLength(0);
  });

  it.each([
    { backend: "bubblewrap", enabled: true, admitted: true },
    { backend: "seatbelt", enabled: true, admitted: true },
    { backend: "bubblewrap", enabled: false, admitted: false },
    { backend: "seatbelt", enabled: false, admitted: false },
    { backend: "direct", enabled: true, admitted: false },
  ] as const)(
    "gates writable-CWD manual saving and quit prompting for $backend with exports=$enabled",
    async ({ backend, enabled, admitted }) => {
      const pi = fakePi();
      const configured: SandboxConfig = {
        ...config(),
        execution: { backend },
        network: { mode: "host" },
        exports: { enabled },
      };
      const { source, reader } = readerFixture([entry("private-report")]);
      const getExportSource = vi.fn(() => source);
      const closeReader = vi.spyOn(reader, "close");
      let beforeQuit:
        ((ctx: ExtensionCommandContext, signal: AbortSignal) => Promise<boolean>) | undefined;
      await createPiSandboxExtension({
        cwd: "/work/project",
        provenance: { source: "local", configPath: "/policy", modelsPath: "/models" },
        workspaceSelection: { name: "host", source: "default" },
        userStateDir: "/home/test/.pi/agent",
        loadConfig: () => Promise.resolve(configured),
        executor: fakeExecutor(),
        getExportSource,
        registerBeforeInteractiveQuit: (handler) => {
          beforeQuit = handler;
        },
      })(pi.api);
      const notify = vi.fn();
      const ctx = context({ hasUI: true, notify });
      const custom = vi.fn(() => Promise.resolve<unknown>(undefined));
      const commandContext = {
        ...ctx,
        waitForIdle: vi.fn(() => Promise.resolve()),
        ui: { ...ctx.ui, custom },
      } as unknown as ExtensionCommandContext;
      await pi.handlers.get("session_start")?.(undefined as never, ctx);

      // Cancelling selection proves the real command reaches the picker without publishing.
      await pi.commands.get("sandbox")!.handler("save", commandContext);
      expect(custom).toHaveBeenCalledTimes(admitted ? 1 : 0);
      if (!admitted)
        expect(notify).toHaveBeenCalledWith("Sandbox saving is disabled or unavailable", "warning");

      custom.mockResolvedValueOnce("exit");
      expect(beforeQuit).toBeDefined();
      expect(await beforeQuit!(commandContext, new AbortController().signal)).toBe(true);
      expect(custom).toHaveBeenCalledTimes(admitted ? 2 : 0);
      expect(getExportSource).toHaveBeenCalledTimes(admitted ? 2 : 0);
      expect(closeReader).toHaveBeenCalledTimes(admitted ? 2 : 0);
    },
  );

  it("reports status, semantic mounts, effective policy, and focused policy details", async () => {
    const pi = fakePi();
    await start(pi, fakeExecutor(), config({ write: "ask", bash: "disabled" }), ["read"]);
    const command = pi.commands.get("sandbox");
    expect(command).toBeDefined();
    expect(await command?.getArgumentCompletions?.("policy w")).toEqual([
      { value: "policy write", label: "policy write" },
    ]);

    const notices: Array<{ readonly message: string; readonly type?: string }> = [];
    const ctx = context({
      notify: (message, type) => notices.push({ message, ...(type === undefined ? {} : { type }) }),
    });
    await command?.handler("", ctx as never);
    expect(notices.at(-1)?.message).toContain("Pi Sandbox: initialized");
    expect(notices.at(-1)?.message).toContain("Config:          /etc/pi-sandbox/config.toml");
    expect(notices.at(-1)?.message).toContain("Extensions:      none");
    expect(notices.at(-1)?.message).toContain("User state:      /home/test/.pi/agent");

    await command?.handler("mounts", ctx as never);
    expect(notices.at(-1)?.message).toContain("/work/project  read/write  host launch directory");
    expect(notices.at(-1)?.message).toContain("Only the launch directory persists writes");

    await command?.handler("policy", ctx as never);
    expect(notices.at(-1)?.message).toContain("write       sandbox    ask");
    expect(notices.at(-1)?.message).toContain("bash        sandbox    disabled");

    await command?.handler("policy write", ctx as never);
    expect(notices.at(-1)?.message).toContain("Policy: write");
    expect(notices.at(-1)?.message).toContain("Approval:        required");
    expect(notices.at(-1)?.message).toContain("Advertised:      no");
    expect(notices.at(-1)?.message).toContain("Cannot write elsewhere on the host");

    await command?.handler("mounts all", ctx as never);
    expect(notices.at(-1)).toEqual({
      message:
        "Usage: /sandbox [save | mounts | policy [read|grep|find|ls|write|edit|bash|user_shell] | mcp [server]]",
      type: "warning",
    });
  });

  it("registers only truthful non-disabled tools", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor, config({ write: "disabled", bash: "deny" }));

    expect([...pi.tools.keys()]).toEqual(["read", "edit", "ls", "find", "grep", "bash"]);
    expect(pi.tools.has("write")).toBe(false);
    expect(pi.activeTools).toEqual([["read", "grep", "find", "ls", "edit", "bash"]]);
    expect(executor.calls).toHaveLength(0);
  });

  it("preserves Pi 1.0 definition metadata without the host edit preview renderer", async () => {
    const pi = fakePi();
    await start(pi, fakeExecutor());
    for (const tool of pi.tools.values()) {
      expect(tool.promptSnippet).toBeTypeOf("string");
      if (tool.promptGuidelines !== undefined) expect(tool.promptGuidelines).toBeInstanceOf(Array);
      expect(
        tool.constrainedSampling === undefined || typeof tool.constrainedSampling === "object",
      ).toBe(true);
    }
    const edit = pi.tools.get("edit");
    expect(edit?.prepareArguments).toBeTypeOf("function");
    expect(
      edit?.prepareArguments?.({ path: "a", edits: '[{"oldText":"a","newText":"b"}]' }),
    ).toMatchObject({
      path: "a",
      edits: [{ oldText: "a", newText: "b" }],
    });
    expect(edit?.renderCall).toBeTypeOf("function");
    expect(edit?.renderResult).toBeTypeOf("function");
    const renderer = edit?.renderCall;
    if (renderer === undefined) throw new Error("missing safe edit renderer");
    const component = renderer(
      { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] },
      {
        fg: (_color: string, text: string) => text,
        bold: (text: string) => text,
      } as Parameters<typeof renderer>[1],
      { lastComponent: undefined } as Parameters<typeof renderer>[2],
    );
    expect(component.render(80)[0]?.trimEnd()).toBe("edit a.txt");
  });

  it("draws edit calls without the host preview even while edit is disabled", async () => {
    const pi = fakePi();
    await start(pi, fakeExecutor(), config({ edit: "disabled" }));
    expect(pi.tools.has("edit")).toBe(false);
    const [resolver] = pi.toolRenderers;
    if (resolver === undefined) throw new Error("missing tool renderer resolver");

    const stock = { renderCall: vi.fn(), renderResult: vi.fn() };
    const renderers = resolver("edit", () => stock);
    expect(renderers?.renderResult).toBe(stock.renderResult);
    const renderer = renderers?.renderCall;
    if (renderer === undefined || renderer === stock.renderCall) {
      throw new Error("missing safe edit renderer");
    }
    const component = renderer(
      { path: "missing.txt", edits: [{ oldText: "a", newText: "b" }] },
      {
        fg: (_color: string, text: string) => text,
        bold: (text: string) => text,
      } as Parameters<typeof renderer>[1],
      { lastComponent: undefined, argsComplete: true } as Parameters<typeof renderer>[2],
    );
    expect(component.render(80)[0]?.trimEnd()).toBe("edit missing.txt");

    const read = { renderCall: vi.fn(), renderResult: vi.fn() };
    const readRenderers = resolver("read", () => read);
    expect(readRenderers?.renderCall).not.toBe(read.renderCall);
    expect(readRenderers?.renderResult).toBe(read.renderResult);
  });

  it("routes all seven tools through the sandbox executor", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor);
    executor.calls.length = 0;

    await executeTool(pi, "read", { path: "a.ts" });
    await executeTool(pi, "write", { path: "new.ts", content: "new" });
    await executeTool(pi, "edit", { path: "a.ts", edits: [{ oldText: "old", newText: "new" }] });
    await executeTool(pi, "ls", { path: "." });
    await executeTool(pi, "find", { pattern: "*.ts", path: "." });
    await executeTool(pi, "grep", { pattern: "match", path: "." });
    await executeTool(pi, "bash", { command: "printf ok" });

    const commands = executor.calls.map((call) => call.argv[0]);
    expect(commands).toEqual(expect.arrayContaining(["/bin/cat", "/bin/sh", "/bin/bash"]));
    expect(
      executor.calls.some((call) => call.argv.some((arg) => arg.includes("/usr/bin/find"))),
    ).toBe(true);
    expect(executor.calls.some((call) => call.argv.some((arg) => arg.includes("/bin/grep")))).toBe(
      true,
    );
    expect(executor.calls.some((call) => call.stdin === "new")).toBe(true);
    expect(executor.calls.every((call) => call.argv.every((arg) => typeof arg === "string"))).toBe(
      true,
    );
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Vitest inspects the mock without invoking it.
    expect(executor.probe).toHaveBeenCalledTimes(1);
  });

  it("describes model tools with the selected execution boundary", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor, {
      ...config(),
      execution: { backend: "direct" },
      network: { mode: "host" },
    });

    for (const name of ["find", "grep", "bash"] as const) {
      expect(pi.tools.get(name)?.description).toContain("directly on the host as the current user");
      expect(pi.tools.get(name)?.description).not.toContain("inside the sandbox");
    }
  });

  it("converts model Bash timeout seconds to executor milliseconds", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    const execute = vi.spyOn(executor, "execute");
    await start(pi, executor);

    await executeTool(pi, "bash", { command: "sleep 1", timeout: 2.5 });

    expect(execute).toHaveBeenLastCalledWith(
      expect.objectContaining({ argv: ["/bin/bash", "-c", "sleep 1"], timeoutMs: 2_500 }),
      expect.anything(),
    );

    await executeTool(pi, "bash", { command: "true", timeout: 3600 });
    expect(execute.mock.calls.at(-1)?.[0].timeoutMs).toBe(3_600_000);
    await expect(executeTool(pi, "bash", { command: "true", timeout: 0 })).rejects.toThrow(
      "greater than 0 and at most 2147483.647",
    );
    await expect(
      executeTool(pi, "bash", { command: "true", timeout: 2_147_483.648 }),
    ).rejects.toThrow("greater than 0 and at most 2147483.647");
    await executeTool(pi, "bash", { command: "true" });
    expect(execute.mock.calls.at(-1)?.[0].timeoutMs).toBeUndefined();
  });

  it("passes cancellation to sandbox execution", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    const execute = vi.spyOn(executor, "execute");
    await start(pi, executor);
    const controller = new AbortController();

    await executeTool(pi, "grep", { pattern: "match" }, controller.signal);

    expect(execute).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ signal: controller.signal }),
    );
  });

  it("passes cancellation to every structured tool child and user shell", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor);
    executor.calls.length = 0;
    const controller = new AbortController();
    const invocations: Array<[ToolName, unknown]> = [
      ["read", { path: "a.ts" }],
      ["write", { path: "new.ts", content: "new" }],
      ["edit", { path: "a.ts", edits: [{ oldText: "old", newText: "new" }] }],
      ["ls", { path: "." }],
      ["find", { pattern: "*.ts", path: "." }],
      ["grep", { pattern: "match", path: "." }],
      ["bash", { command: "printf ok" }],
    ];
    for (const [name, input] of invocations) {
      const before = executor.calls.length;
      await executeTool(pi, name, input, controller.signal);
      expect(executor.calls.slice(before).every((call) => call.signal === controller.signal)).toBe(
        true,
      );
    }

    const event: UserBashEvent = {
      type: "user_bash",
      command: "pwd",
      cwd: "/work/project",
      excludeFromContext: false,
    };
    await pi.handlers.get("user_bash")?.(event as never, context({ signal: controller.signal }));
    expect(executor.calls.at(-1)?.signal).toBe(controller.signal);
  });

  it("denies before execution and never invokes a host fallback", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor, config({ write: "deny" }));
    executor.calls.length = 0;

    await expect(executeTool(pi, "write", { path: "x", content: "x" })).rejects.toThrow(
      "policy_denied",
    );
    expect(executor.calls).toHaveLength(0);
  });

  it("uses the exact frozen arguments approved before an asynchronous prompt", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    let release!: () => void;
    const prompt = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ctx = context({
      hasUI: true,
      select: async () => {
        await prompt;
        return "Allow once";
      },
    });
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(config({ write: "ask" })),
      executor,
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, context());
    const input = { path: "approved.txt", content: "approved" };
    const operation = pi.tools.get("write")?.execute("call", input, undefined, undefined, ctx);
    input.path = "changed.txt";
    input.content = "changed";
    release();
    await operation;

    const write = executor.calls.find((call) => call.argv[0] === "/bin/sh");
    expect(write?.argv).toContain("/work/project/approved.txt");
    expect(write?.stdin).toBe("approved");
  });

  it("uses the normal Pi tool rendering and shows bounded identifying arguments in approvals", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor, config({ bash: "ask", write: "ask" }));
    executor.calls.length = 0;
    const prompts: string[] = [];
    const ctx = context({
      hasUI: true,
      select: (title) => {
        prompts.push(title);
        return Promise.resolve("Allow once");
      },
    });
    const command = `printf '${"x".repeat(3_000)}'`;
    await pi.tools.get("bash")?.execute("bash", { command }, undefined, undefined, ctx);
    expect(prompts[0]).toMatch(/^Allow bash: printf/);
    expect(Buffer.byteLength(prompts[0]!)).toBeLessThan(1100);

    const content = `${"h".repeat(2_000)}middle${"t".repeat(2_000)}`;
    await pi.tools
      .get("write")
      ?.execute("write", { path: "target.txt", content }, undefined, undefined, ctx);
    expect(prompts[1]).toBe("Allow write: /work/project/target.txt?");
    expect(prompts[1]).not.toContain(content);

    await expect(
      pi.tools
        .get("bash")
        ?.execute("large", { command: "x".repeat(8 * 1024 + 1) }, undefined, undefined, ctx),
    ).resolves.toBeDefined();
    expect(prompts[2]).toMatch(/^Allow bash: x/);
    expect(Buffer.byteLength(prompts[2]!)).toBeLessThan(1100);
  });

  it("approves and executes the same canonical lexical path", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor, config({ read: "ask" }));
    executor.calls.length = 0;
    const prompts: string[] = [];
    const ctx = context({
      hasUI: true,
      select: (title) => {
        prompts.push(title);
        return Promise.resolve("Allow once");
      },
    });
    const cases = [
      ["@relative\u202Fname.txt", "/work/project/@relative\u202Fname.txt"],
      ["@~/home.txt", "/work/project/@~/home.txt"],
      ["~/home.txt", "/run/pi-sandbox/home/home.txt"],
    ] as const;
    for (const [input, expected] of cases) {
      const before = executor.calls.length;
      await pi.tools.get("read")?.execute("read", { path: input }, undefined, undefined, ctx);
      expect(prompts.at(-1)).toBe(`Allow read: ${expected}?`);
      expect(executor.calls.slice(before).some((call) => call.argv.includes(expected))).toBe(true);
    }
  });

  it("routes user shell through sandbox operations", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor);
    const event: UserBashEvent = {
      type: "user_bash",
      command: "pwd",
      cwd: "/work/project",
      excludeFromContext: false,
    };

    const result = (await pi.handlers.get("user_bash")?.(
      event as never,
      context(),
    )) as UserBashEventResult;
    expect(result.result?.exitCode).toBe(0);
    expect(executor.calls.at(-1)?.argv).toEqual(["/bin/bash", "-c", "pwd"]);
  });

  it("preserves user-shell stream interleaving and reports truncation", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor);
    vi.spyOn(executor, "execute").mockImplementation((request, options) => {
      if (request.argv[0] !== "/bin/bash")
        return Promise.resolve({
          exitCode: 0,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
        });
      const tail = Buffer.alloc(60 * 1024, 120);
      options?.onStdout?.(tail);
      options?.onStdout?.(Buffer.from("\u001b[31mone\u001b[0m\r\n"));
      options?.onStderr?.(Buffer.from("two\u0000\u0085\u0090\u009c\n"));
      return Promise.resolve({
        exitCode: 0,
        signal: null,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
      });
    });
    const result = (await pi.handlers.get("user_bash")?.(
      {
        type: "user_bash",
        command: "output",
        cwd: "/work/project",
        excludeFromContext: false,
      } as never,
      context(),
    )) as UserBashEventResult;
    expect(result.result?.output).toContain("two\n");
    expect(result.result?.output).not.toContain("\u001b");
    expect(result.result?.output).not.toContain("\r");
    expect(result.result?.output).not.toContain("\u0000");
    expect(result.result?.output).not.toContain("\u0085");
    expect(result.result?.output).not.toContain("\u0090");
    expect(result.result?.output).not.toContain("\u009c");
    expect(result.result?.output.indexOf("one\n")).toBeLessThan(
      result.result?.output.indexOf("two\n") ?? -1,
    );
    expect(result.result?.truncated).toBe(true);
  });

  it("reports user-shell cancellation with its bounded partial output", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor);
    const controller = new AbortController();
    vi.spyOn(executor, "execute").mockImplementation((_request, options) => {
      options?.onStdout?.(Buffer.from("partial output"));
      controller.abort();
      return Promise.reject(new SandboxExecutionError("sandbox_aborted"));
    });
    const result = (await pi.handlers.get("user_bash")?.(
      {
        type: "user_bash",
        command: "wait",
        cwd: "/work/project",
        excludeFromContext: false,
      } as never,
      context({ signal: controller.signal }),
    )) as UserBashEventResult;
    expect(result.result).toMatchObject({ cancelled: true, exitCode: undefined });
    expect(result.result?.output).toContain("partial output");
  });

  it("returns a blocking user-shell result when the extension context becomes stale", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor);
    vi.spyOn(executor, "execute").mockRejectedValue(
      new SandboxExecutionError("sandbox_process_failed"),
    );
    const controller = new AbortController();
    let signalReads = 0;
    const staleContext = {
      ...context(),
      get signal() {
        signalReads += 1;
        if (signalReads > 1) throw new Error("extension context is stale");
        return controller.signal;
      },
    } as ExtensionContext;

    const result = (await pi.handlers.get("user_bash")?.(
      {
        type: "user_bash",
        command: "wait",
        cwd: "/work/project",
        excludeFromContext: false,
      } as never,
      staleContext,
    )) as UserBashEventResult;

    expect(signalReads).toBe(1);
    expect(result.result).toMatchObject({ cancelled: false, exitCode: 1 });
    expect(result.result?.output).toContain("sandbox_process_failed");
  });

  it("returns a blocking user-shell result when the initial signal read fails", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor);
    const staleContext = {
      ...context(),
      get signal() {
        throw new Error("extension context is stale");
      },
    } as ExtensionContext;

    const result = (await pi.handlers.get("user_bash")?.(
      {
        type: "user_bash",
        command: "wait",
        cwd: "/work/project",
        excludeFromContext: false,
      } as never,
      staleContext,
    )) as UserBashEventResult;

    expect(result.result).toMatchObject({ cancelled: true, exitCode: undefined });
    expect(result.result?.output).toContain("extension context is stale");
    expect(executor.calls).toHaveLength(0);
  });

  it("runs user shell without consulting approval UI", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor);
    executor.calls.length = 0;
    const select = vi.fn(() => Promise.resolve("Deny"));
    const result = (await pi.handlers.get("user_bash")?.(
      {
        type: "user_bash",
        command: "pwd",
        cwd: "/work/project",
        excludeFromContext: false,
      } as never,
      context({ hasUI: true, select }),
    )) as UserBashEventResult;
    expect(result.result).toMatchObject({ cancelled: false, exitCode: 0 });
    expect(executor.calls.at(-1)?.argv).toEqual(["/bin/bash", "-c", "pwd"]);
    expect(select).not.toHaveBeenCalled();
  });

  it("blocks user shell when managed initialization failed", async () => {
    const pi = fakePi();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.reject(new Error("configuration failed")),
      executor: fakeExecutor(),
    })(pi.api);
    await expect(pi.handlers.get("session_start")?.(undefined as never, context())).rejects.toThrow(
      "configuration failed",
    );
    const result = (await pi.handlers.get("user_bash")?.(
      {
        type: "user_bash",
        command: "pwd",
        cwd: "/work/project",
        excludeFromContext: false,
      } as never,
      context(),
    )) as UserBashEventResult;
    expect(result.result?.exitCode).toBe(1);
  });

  it("awaits session maintenance before making tools available", async () => {
    const pi = fakePi();
    let enter!: () => void;
    let finish!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const onSessionStart = vi.fn<(file: string | undefined) => Promise<void>>(async () => {
      enter();
      await finished;
    });
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(config()),
      executor: fakeExecutor(),
      onSessionStart,
    })(pi.api);
    const file = "/home/test/.pi/agent/sessions/--work-project--/initial.jsonl";
    const pending = pi.handlers.get("session_start")?.(
      undefined as never,
      context({ sessionFile: file }),
    );
    await entered;
    expect(onSessionStart).toHaveBeenCalledExactlyOnceWith(file);
    expect(pi.tools.size).toBe(0);
    expect(pi.activeTools).toHaveLength(0);
    finish();
    await pending;
    expect(pi.tools.size).toBe(7);
    expect(pi.activeTools).toHaveLength(1);
  });

  it("tracks the current file on initial, resumed, and new replacement sessions", async () => {
    const onSessionStart = vi.fn(() => Promise.resolve());
    const extension = createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(config()),
      executor: fakeExecutor(),
      onSessionStart,
    });
    const files = [
      "/home/test/.pi/agent/sessions/--work-project--/initial.jsonl",
      "/home/test/.pi/agent/sessions/--work-project--/old-resumed.jsonl",
      undefined,
    ];
    for (const file of files) {
      const pi = fakePi();
      await extension(pi.api);
      const ctx = context(file === undefined ? {} : { sessionFile: file });
      await pi.handlers.get("session_start")?.(undefined as never, ctx);
      await pi.handlers.get("session_shutdown")?.(undefined as never, ctx);
    }
    expect(onSessionStart.mock.calls).toEqual(files.map((file) => [file]));
  });

  it("starts normally without an optional session maintenance callback", async () => {
    const pi = fakePi();
    const getSessionFile = vi.fn(() => {
      throw new Error("Session file access was unnecessary");
    });
    const ctx = context();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(config()),
      executor: fakeExecutor(),
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, {
      ...ctx,
      sessionManager: { ...ctx.sessionManager, getSessionFile },
    });
    expect(getSessionFile).not.toHaveBeenCalled();
    expect(pi.tools.size).toBe(7);
  });

  it("clears session state without closing the process-owned executor", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor);

    await pi.handlers.get("session_shutdown")?.(undefined as never, context());

    // eslint-disable-next-line @typescript-eslint/unbound-method -- Vitest inspects the mock without invoking it.
    expect(executor.close).not.toHaveBeenCalled();
    const result = (await pi.handlers.get("user_bash")?.(
      {
        type: "user_bash",
        command: "pwd",
        cwd: "/work/project",
        excludeFromContext: false,
      } as never,
      context(),
    )) as UserBashEventResult;
    expect(result.result?.exitCode).toBe(1);
  });

  it("waits for backend startup before publishing managed tools", async () => {
    const pi = fakePi();
    const probe = deferred<void>();
    const executor = { ...fakeExecutor(), probe: () => probe.promise };
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(config()),
      executor,
    })(pi.api);
    const starting = pi.handlers.get("session_start")?.(undefined as never, context());
    await Promise.resolve();
    expect(pi.tools.size).toBe(0);
    expect(pi.activeTools).toEqual([]);
    probe.resolve();
    await starting;
    expect(pi.tools.size).toBe(7);
  });

  it("retains audit binding through reload while retiring outgoing tool wrappers", async () => {
    const service = new FakeService();
    const auditClient = new AuditManager(service, "/work/project", { source: "local" });
    const cfg = config();
    const audited = {
      ...cfg,
      audit: { enabled: true },
      tools: { ...cfg.tools, write: { ...cfg.tools.write!, audit: true } },
    };
    const create = async () => {
      const pi = fakePi();
      await createPiSandboxExtension({
        cwd: "/work/project",
        provenance: { source: "local", configPath: "/policy", modelsPath: "/models" },
        workspaceSelection: { name: "host", source: "default" },
        userStateDir: "/home/test/.pi/agent",
        loadConfig: () => Promise.resolve(audited),
        executor: fakeExecutor(),
        auditClient,
      })(pi.api);
      await pi.handlers.get("session_start")!(undefined as never, context());
      return pi;
    };
    const first = await create();
    const binding = await auditClient.captureInvocation("pi-session-1");
    const oldTool = first.tools.get("write")!;
    await first.handlers.get("session_shutdown")!(
      { type: "session_shutdown", reason: "reload" } as never,
      context(),
    );
    const second = await create();
    expect(await auditClient.captureInvocation("pi-session-1")).toBe(binding);
    expect(service.calls.map((call) => call.operation)).toEqual(["audit_open"]);
    await expect(
      oldTool.execute("stale", { path: "file", content: "old" }, undefined, undefined, context()),
    ).rejects.toThrow();
    await second.handlers.get("session_shutdown")!(
      { type: "session_shutdown", reason: "quit" } as never,
      context(),
    );
    expect(service.calls.map((call) => call.operation)).toEqual(["audit_open", "audit_close"]);
    expect(auditClient.isCurrent(binding)).toBe(false);
  });
  it.each(["new", "resume", "fork", "reload"])(
    "does not close process resources on %s session replacement",
    async (reason) => {
      const pi = fakePi();
      const onProcessShutdown = vi.fn(() => Promise.resolve());
      await createPiSandboxExtension({
        cwd: "/work/project",
        provenance: {
          source: "local",
          configPath: "/etc/pi-sandbox/config.toml",
          modelsPath: "/etc/pi-sandbox/models.json",
        },
        workspaceSelection: { name: "host", source: "default" },
        userStateDir: "/home/test/.pi/agent",
        loadConfig: () => Promise.resolve(config()),
        executor: fakeExecutor(),
        onProcessShutdown,
      })(pi.api);
      await pi.handlers.get("session_start")?.(undefined as never, context());
      await pi.handlers.get("session_shutdown")?.(
        { type: "session_shutdown", reason } as never,
        context(),
      );
      expect(onProcessShutdown).not.toHaveBeenCalled();
    },
  );

  it("awaits process resource cleanup on normal quit", async () => {
    const pi = fakePi();
    const closing = deferred<void>();
    const entered = deferred<void>();
    const onProcessShutdown = vi.fn(() => {
      entered.resolve();
      return closing.promise;
    });
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(config()),
      executor: fakeExecutor(),
      onProcessShutdown,
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, context());
    let completed = false;
    const shutdown = Promise.resolve(
      pi.handlers.get("session_shutdown")?.(
        { type: "session_shutdown", reason: "quit" } as never,
        context(),
      ),
    ).then(() => {
      completed = true;
    });
    await entered.promise;
    expect(completed).toBe(false);
    closing.resolve();
    await shutdown;
    expect(completed).toBe(true);
    expect(onProcessShutdown).toHaveBeenCalledTimes(1);
  });

  it("revokes tool and shell access when the same extension runtime is started twice", async () => {
    const pi = fakePi();
    const executor = fakeExecutor();
    await start(pi, executor);
    await expect(pi.handlers.get("session_start")?.(undefined as never, context())).rejects.toThrow(
      "started more than once",
    );
    await expect(executeTool(pi, "write", { path: "blocked", content: "blocked" })).rejects.toThrow(
      "not available",
    );
    const result = (await pi.handlers.get("user_bash")?.(
      { type: "user_bash", command: "pwd" } as never,
      context(),
    )) as UserBashEventResult;
    expect(result.result?.exitCode).toBe(1);
    expect(executor.calls).toHaveLength(0);
  });

  it("does not carry session approval grants into a replacement extension runtime", async () => {
    const executor = fakeExecutor();
    const cfg = config({ write: "ask" });
    const granted = {
      ...cfg,
      tools: { ...cfg.tools, write: { ...cfg.tools.write!, sessionGrant: "offer" as const } },
    };
    const first = fakePi();
    await start(first, executor, granted);
    const select = vi.fn(() => Promise.resolve("Allow for session"));
    const ctx = context({ hasUI: true, select });
    const invoke = (pi: FakePi) =>
      pi.tools
        .get("write")!
        .execute("call", { path: "note", content: "safe" }, undefined, undefined, ctx);
    await invoke(first);
    await invoke(first);
    expect(select).toHaveBeenCalledTimes(1);
    await first.handlers.get("session_shutdown")?.(undefined as never, context());
    await expect(invoke(first)).rejects.toThrow("not available");
    const second = fakePi();
    await start(second, executor, granted);
    await invoke(second);
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("reuses the process-owned executor across logical extension sessions", async () => {
    const executor = fakeExecutor();
    const first = fakePi();
    await start(first, executor);
    await first.handlers.get("session_shutdown")?.(undefined as never, context());

    const second = fakePi();
    await start(second, executor);
    await executeTool(second, "write", { path: "next-session.txt", content: "persisted" });

    expect(
      executor.calls.some((call) => call.argv.includes("/work/project/next-session.txt")),
    ).toBe(true);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Vitest inspects the mock without invoking it.
    expect(executor.close).not.toHaveBeenCalled();
  });
});

describe("known read-only Bash commands", () => {
  const REDIRECTION_ISSUE = "output redirection to a file is not read-only";

  function classified(command: string): BashAnalysis {
    return command.startsWith("ls")
      ? { commandClass: "known_read_only", version: 7, commands: ["ls"] }
      : {
          commandClass: "unclassified",
          version: 7,
          issue: { code: "unsupported_redirection", message: REDIRECTION_ISSUE, offset: 5 },
        };
  }

  function fakeAnalyzer(
    classify: (command: string) => BashAnalysis | Promise<BashAnalysis> = classified,
  ): BashCommandAnalyzer & { readonly analyzed: string[] } {
    const analyzed: string[] = [];
    return {
      version: 7,
      commands: [
        { name: "cd", kind: "shell_builtin", summary: "cd [DIR]" },
        { name: "ls", kind: "executable", summary: "ls [-la] [FILE...]" },
        { name: "cat", kind: "executable", summary: "cat [FILE...]" },
      ],
      analyzed,
      async analyze(command) {
        analyzed.push(command);
        return classify(command);
      },
    };
  }

  function realAnalyzer() {
    return createBashCommandAnalyzer(
      { backend: "bubblewrap", cwd: "/work/project", environment: { PATH: "/usr/bin:/bin" } },
      { isExecutableFile: () => Promise.resolve(true), realpath: (path) => Promise.resolve(path) },
    );
  }

  function classConfig(main: SubjectPolicy, knownReadOnly?: CommandClassPolicy): SandboxConfig {
    const base = config();
    return {
      ...base,
      tools: {
        ...base.tools,
        bash: {
          ...main,
          audit: false,
          ...(knownReadOnly === undefined
            ? {}
            : { commandClasses: { known_read_only: knownReadOnly } }),
        },
      },
    };
  }

  async function startClassified(
    cfg: SandboxConfig,
    analyzer?: BashCommandAnalyzer,
    auditClient?: AuditClient,
  ) {
    const pi = fakePi();
    const executor = fakeExecutor();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(cfg),
      executor,
      ...(analyzer === undefined ? {} : { bashAnalyzer: analyzer }),
      ...(auditClient === undefined ? {} : { auditClient }),
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, context());
    return { pi, executor };
  }

  function promptingContext(answer: (choices: readonly string[]) => string | undefined) {
    const prompts: Array<{ readonly title: string; readonly choices: readonly string[] }> = [];
    const notices: string[] = [];
    const ctx = context({
      hasUI: true,
      select: (title, ...rest) => {
        const choices = (rest as unknown as [readonly string[]])[0];
        prompts.push({ title, choices });
        return Promise.resolve(answer(choices));
      },
      notify: (message) => notices.push(message),
    });
    return { ctx, prompts, notices };
  }

  function runBash(pi: FakePi, command: string, ctx = context()) {
    return pi.tools.get("bash")!.execute("call-bash", { command }, undefined, undefined, ctx);
  }

  const bashCalls = (executor: ReturnType<typeof fakeExecutor>) =>
    executor.calls.filter((call) => call.argv[1] === "-c").map((call) => call.argv[2]);

  it("authorizes custom shapes and complete mixed pipelines, and audits their separate provenance", async () => {
    const commandSets = {
      "Utility-Read": {
        commands: ["utility", "/usr/libexec/pi-sandbox/utility"],
        mode: "allow" as const,
        sessionGrant: "never" as const,
        requiredFlags: ["--read"],
        optionalFlags: [],
        options: { "--format": { kind: "values" as const, values: ["text", "json"] } },
        operands: { min: 1, max: 1 },
      },
    };
    const events: AuditEvent[] = [];
    const auditClient: AuditClient = createTestAuditClient((event) => {
      events.push(event);
      return Promise.resolve();
    });
    const base = classConfig(
      { mode: "ask", sessionGrant: "offer", commandSets },
      { mode: "allow", sessionGrant: "never" },
    );
    const cfg = {
      ...base,
      audit: { enabled: true as const },
      tools: { ...base.tools, bash: { ...base.tools.bash!, audit: true } },
    };
    const analyzer = () =>
      createBashCommandAnalyzer(
        {
          backend: "bubblewrap",
          cwd: "/work/project",
          environment: { PATH: "/usr/bin:/bin" },
          commandSets,
        },
        {
          isExecutableFile: () => Promise.resolve(true),
          realpath: (path) => Promise.resolve(path),
        },
      );
    const { pi, executor } = await startClassified(cfg, analyzer(), auditClient);
    const { ctx, prompts } = promptingContext(() => "Deny");
    const accepted = [
      "utility --read --format=json file",
      "/usr/libexec/pi-sandbox/utility --read --format=json file",
      "utility --read file | grep result",
      "sleep 0; utility --read file",
    ];
    for (const command of accepted) await runBash(pi, command, ctx);
    expect(prompts).toHaveLength(0);
    for (const command of [
      "utility --write file",
      "utility --read file | unknown file",
      "utility --read file > output",
      Array.from({ length: 257 }, () => "utility --read file").join("; "),
    ])
      await expect(runBash(pi, command, ctx)).rejects.toThrow("Pi Sandbox denied bash");
    expect(prompts).toHaveLength(4);
    expect(events.at(-1)).toMatchObject({ event: "tool_denied", command_class: "unclassified" });
    expect(bashCalls(executor)).toEqual(accepted);
    const intents = events.filter((event) => event.event === "tool_execution_intent");
    expect(intents).toHaveLength(accepted.length);
    for (const intent of intents)
      expect(intent).toMatchObject({
        tool: "bash",
        command_class: "configured_command",
        command_set_ids: ["Utility-Read"],
        approval_source: "policy",
      });
    expect(
      events
        .filter((event) => event.event !== "tool_execution_intent" && event.event !== "tool_denied")
        .every((event) => event.command_set_ids === undefined),
    ).toBe(true);
    const customOnly = await startClassified(
      classConfig({ mode: "deny", sessionGrant: "never", commandSets }),
      analyzer(),
    );
    await runBash(customOnly.pi, "utility --read file");
    await expect(runBash(customOnly.pi, "utility --read file | grep result")).rejects.toThrow(
      "policy_denied",
    );
    expect(bashCalls(customOnly.executor)).toEqual(["utility --read file"]);
    const fallback = await startClassified(
      classConfig({ mode: "ask", sessionGrant: "offer", commandSets }),
      analyzer(),
    );
    const prompt = promptingContext(() => "Deny");
    await expect(
      runBash(fallback.pi, "utility --read file | grep result", prompt.ctx),
    ).rejects.toThrow("Pi Sandbox denied bash");
    expect(prompt.prompts[0]?.title).toBe("Allow bash: utility --read file | grep result?");
    expect(bashCalls(fallback.executor)).toEqual([]);
  });

  it("allows known read-only commands without a prompt and explains unclassified denials", async () => {
    const analyzer = fakeAnalyzer();
    const { pi, executor } = await startClassified(
      classConfig(
        { mode: "deny", sessionGrant: "never" },
        { mode: "allow", sessionGrant: "never" },
      ),
      analyzer,
    );
    const { ctx, prompts } = promptingContext(() => "Deny");
    await expect(runBash(pi, "ls -la", ctx)).resolves.toBeDefined();
    expect(prompts).toHaveLength(0);
    await expect(runBash(pi, "echo x > out", ctx)).rejects.toThrow(
      `Pi Sandbox denied bash: policy_denied; not a known read-only command: ${REDIRECTION_ISSUE}`,
    );
    expect(bashCalls(executor)).toEqual(["ls -la"]);
    expect(analyzer.analyzed).toEqual(["ls -la", "echo x > out"]);
    await executeTool(pi, "write", { path: "note.txt", content: "text" });
    expect(analyzer.analyzed).toHaveLength(2);
  });

  it.each<[string, (command: string) => BashAnalysis | Promise<BashAnalysis>]>([
    ["throws", () => Promise.reject(new Error("analyzer crashed"))],
    [
      "reports another registry version",
      (): BashAnalysis => ({ commandClass: "known_read_only", version: 8, commands: ["ls"] }),
    ],
    ["returns no result", () => null as unknown as BashAnalysis],
    [
      "returns an unknown class",
      () => ({ commandClass: "safe", version: 7, commands: [] }) as unknown as BashAnalysis,
    ],
    [
      "omits the issue",
      () => ({ commandClass: "unclassified", version: 7 }) as unknown as BashAnalysis,
    ],
    [
      "omits the stage commands",
      () => ({ commandClass: "known_read_only", version: 7 }) as unknown as BashAnalysis,
    ],
    [
      "reports no stage commands",
      (): BashAnalysis => ({ commandClass: "known_read_only", version: 7, commands: [] }),
    ],
    [
      "reports an empty stage command",
      (): BashAnalysis => ({ commandClass: "known_read_only", version: 7, commands: ["ls", ""] }),
    ],
    [
      "reports a non-string stage command",
      () =>
        ({
          commandClass: "known_read_only",
          version: 7,
          commands: ["ls", 1],
        }) as unknown as BashAnalysis,
    ],
    [
      "reports an unknown issue code",
      () =>
        ({
          commandClass: "unclassified",
          version: 7,
          issue: { code: "unreadable", message: REDIRECTION_ISSUE },
        }) as unknown as BashAnalysis,
    ],
    [
      "reports a non-string issue message",
      () =>
        ({
          commandClass: "unclassified",
          version: 7,
          issue: { code: "unsupported_syntax", message: 1 },
        }) as unknown as BashAnalysis,
    ],
    [
      "reports an empty issue message",
      (): BashAnalysis => ({
        commandClass: "unclassified",
        version: 7,
        issue: { code: "unsupported_syntax", message: "" },
      }),
    ],
    ...[-1, 1.5, Number.NaN, "3", null].map((offset): [string, () => BashAnalysis] => [
      `reports issue offset ${String(offset)}`,
      () =>
        ({
          commandClass: "unclassified",
          version: 7,
          issue: { code: "unsupported_syntax", message: REDIRECTION_ISSUE, offset },
        }) as unknown as BashAnalysis,
    ]),
  ])("fails closed when the analyzer %s", async (_name, classify) => {
    const { pi, executor } = await startClassified(
      classConfig(
        { mode: "deny", sessionGrant: "never" },
        { mode: "allow", sessionGrant: "never" },
      ),
      fakeAnalyzer(classify),
    );
    await expect(runBash(pi, "ls")).rejects.toThrow(
      "Pi Sandbox denied bash: policy_denied; not a known read-only command: command analysis failed",
    );
    expect(bashCalls(executor)).toEqual([]);
  });

  it("bounds and sanitizes analyzer issues in the denial message", async () => {
    const prefix = "Pi Sandbox denied bash: policy_denied; not a known read-only command: ";
    const denialIssue = async (message: string): Promise<string> => {
      const { pi } = await startClassified(
        classConfig(
          { mode: "deny", sessionGrant: "never" },
          { mode: "ask", sessionGrant: "never" },
        ),
        fakeAnalyzer(() => ({
          commandClass: "unclassified",
          version: 7,
          issue: { code: "unsupported_syntax", message, offset: 0 },
        })),
      );
      const error = (await runBash(pi, "x").catch((cause: unknown) => cause)) as Error;
      expect(error.message.startsWith(prefix)).toBe(true);
      return error.message.slice(prefix.length);
    };
    const sanitized = await denialIssue(`bad\u001b[31m${"x".repeat(2_000)}`);
    expect(sanitized).toMatch(/^bad \[31mx+…$/u);
    expect(Buffer.byteLength(sanitized)).toBe(512);
    const exact = `${"é".repeat(255)}xy`;
    expect(Buffer.byteLength(exact)).toBe(512);
    expect(await denialIssue(exact)).toBe(exact);
    const over = await denialIssue(`${exact}z`);
    expect(over).toBe(`${"é".repeat(254)}…`);
    expect(Buffer.byteLength(over)).toBeLessThanOrEqual(512);
  });

  it("labels class prompts and grants only class-scoped session approval", async () => {
    const { pi, executor } = await startClassified(
      classConfig({ mode: "deny", sessionGrant: "never" }, { mode: "ask", sessionGrant: "offer" }),
      fakeAnalyzer(),
    );
    const { ctx, prompts, notices } = promptingContext(
      () => "Allow known read-only commands for session",
    );
    await runBash(pi, "ls", ctx);
    expect(prompts).toEqual([
      {
        title: "Allow bash (known read-only): ls?",
        choices: ["Allow once", "Allow known read-only commands for session", "Deny"],
      },
    ]);
    await runBash(pi, "ls -a", ctx);
    expect(prompts).toHaveLength(1);
    await expect(runBash(pi, "rm -rf target", ctx)).rejects.toThrow(
      `Pi Sandbox denied bash: policy_denied; not a known read-only command: ${REDIRECTION_ISSUE}`,
    );
    expect(bashCalls(executor)).toEqual(["ls", "ls -a"]);
    await pi.commands.get("sandbox")?.handler("policy bash", ctx as never);
    expect(notices.at(-1)).toContain("Known read-only:   ask");
    expect(notices.at(-1)).toContain("  Approval:        session grant active");
    expect(notices.at(-1)).toContain("  Active grant:    yes");
    expect(notices.at(-1)).toContain("Known read-only commands (registry version 7):");
    expect(notices.at(-1)).toContain("  Shell builtins: cd\n  Executables: ls, cat");
    await pi.commands.get("sandbox")?.handler("policy", ctx as never);
    expect(notices.at(-1)).toMatch(/bash \(known read-only\)\s+sandbox\s+ask\s+offer\s+yes/u);
  });

  it("prompts unclassified commands under the main policy with tool-scoped choices", async () => {
    const { pi } = await startClassified(
      classConfig({ mode: "ask", sessionGrant: "never" }, { mode: "ask", sessionGrant: "offer" }),
      fakeAnalyzer(),
    );
    const { ctx, prompts } = promptingContext(() => "Deny");
    await expect(runBash(pi, "echo > out", ctx)).rejects.toThrow(
      /^Pi Sandbox denied bash: user_denied$/u,
    );
    expect(prompts).toEqual([
      {
        title: `Allow bash: echo > out?\n\nAutomatic approval unavailable:\n${REDIRECTION_ISSUE}`,
        choices: ["Allow once", "Deny"],
      },
    ]);
  });

  it.each(["Allow once", "Deny"])(
    "explains a real executable lookup failure and preserves %s",
    async (answer) => {
      const command = "sed -n '87,115p' /tmp/input.ini";
      const analyzer = createBashCommandAnalyzer(
        { backend: "bubblewrap", cwd: "/work/project", environment: { PATH: "/usr/bin:/bin" } },
        {
          isExecutableFile: () => Promise.resolve(false),
          realpath: (path) => Promise.resolve(path),
        },
      );
      const { pi, executor } = await startClassified(
        classConfig(
          { mode: "ask", sessionGrant: "never" },
          { mode: "allow", sessionGrant: "never" },
        ),
        analyzer,
      );
      const { ctx, prompts } = promptingContext(() => answer);
      if (answer === "Allow once") await expect(runBash(pi, command, ctx)).resolves.toBeDefined();
      else
        await expect(runBash(pi, command, ctx)).rejects.toThrow(
          /^Pi Sandbox denied bash: user_denied$/u,
        );
      expect(prompts).toEqual([
        {
          title: `Allow bash: ${command}?\n\nAutomatic approval unavailable:\n"sed" was not found on PATH`,
          choices: ["Allow once", "Deny"],
        },
      ]);
      expect(bashCalls(executor)).toEqual(answer === "Allow once" ? [command] : []);
    },
  );

  it("shows the generic analysis failure without exposing an analyzer exception", async () => {
    const { pi, executor } = await startClassified(
      classConfig({ mode: "ask", sessionGrant: "never" }, { mode: "allow", sessionGrant: "never" }),
      fakeAnalyzer(() => {
        throw new Error("private error details");
      }),
    );
    const { ctx, prompts } = promptingContext(() => "Deny");
    await expect(runBash(pi, "ls", ctx)).rejects.toThrow(/^Pi Sandbox denied bash: user_denied$/u);
    expect(prompts).toEqual([
      {
        title: "Allow bash: ls?\n\nAutomatic approval unavailable:\ncommand analysis failed",
        choices: ["Allow once", "Deny"],
      },
    ]);
    expect(bashCalls(executor)).toEqual([]);
  });

  it("bounds and sanitizes the issue passed through the managed approval prompt", async () => {
    const { pi } = await startClassified(
      classConfig({ mode: "ask", sessionGrant: "never" }, { mode: "allow", sessionGrant: "never" }),
      fakeAnalyzer(() => ({
        commandClass: "unclassified",
        version: 7,
        issue: { code: "unsupported_syntax", message: `bad\n\u001b\u202e${"é".repeat(400)}` },
      })),
    );
    const { ctx, prompts } = promptingContext(() => "Deny");
    await expect(runBash(pi, "x", ctx)).rejects.toThrow(/^Pi Sandbox denied bash: user_denied$/u);
    expect(prompts[0]?.title).toBe(
      `Allow bash: x?\n\nAutomatic approval unavailable:\nbad   ${"é".repeat(251)}…`,
    );
  });

  it("uses the exact frozen command for analysis and execution", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const analyzer = fakeAnalyzer(async (command) => {
      await gate;
      return classified(command);
    });
    const { pi, executor } = await startClassified(
      classConfig(
        { mode: "deny", sessionGrant: "never" },
        { mode: "allow", sessionGrant: "never" },
      ),
      analyzer,
    );
    const input = { command: "ls" };
    const running = pi.tools.get("bash")!.execute("call", input, undefined, undefined, context());
    input.command = "rm -rf /work/project";
    release();
    await running;
    expect(analyzer.analyzed).toEqual(["ls"]);
    expect(bashCalls(executor)).toEqual(["ls"]);
  });

  it("does not analyze Bash without an effective class policy", async () => {
    const analyzer = fakeAnalyzer();
    const { pi } = await startClassified(
      classConfig({ mode: "ask", sessionGrant: "never" }),
      analyzer,
    );
    const { ctx, prompts } = promptingContext(() => "Allow once");
    await runBash(pi, "ls", ctx);
    expect(analyzer.analyzed).toEqual([]);
    expect(prompts[0]?.title).toBe("Allow bash: ls?");
    const notices: string[] = [];
    await pi.commands
      .get("sandbox")
      ?.handler("policy bash", context({ notify: (message) => notices.push(message) }) as never);
    expect(notices.at(-1)).not.toContain("Known read-only");
    expect(notices.at(-1)).not.toContain("registry version");
  });

  it("classifies nested code-mode Bash calls through the managed authorization path", async () => {
    const analyzer = realAnalyzer();
    const commands = [
      String.raw`grep "a\|b" file`,
      "cd ~/project && pwd",
      "sed -n '/start/,/end/p' file",
      "sleep 0",
    ];
    const base = classConfig(
      { mode: "deny", sessionGrant: "never" },
      { mode: "allow", sessionGrant: "never" },
    );
    const cfg = { ...base, codemode: { enabled: true, timeoutMs: 10_000 } };
    const pi = fakePi();
    const executor = fakeExecutor();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () => Promise.resolve(cfg),
      executor,
      bashAnalyzer: analyzer,
      features: { config: cfg, servers: [], selected: () => true },
    })(pi.api);
    await pi.handlers.get("session_start")?.(undefined as never, context());
    const bash = pi.tools.get("bash")!;
    let nested = 0;
    const ctx = {
      ...context(),
      sessionManager: { ...context().sessionManager, getBranch: () => [] },
      tools: [bash],
      async executeTool(name: string, args: unknown, options: { signal?: AbortSignal }) {
        const id = `nested-${++nested}`;
        try {
          const result = await pi.tools
            .get(name)!
            .execute(id, args, options.signal, undefined, ctx);
          return { toolCall: { id }, result, isError: false };
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          return { toolCall: { id }, result: { content: [{ type: "text", text }] }, isError: true };
        }
      },
    } as unknown as ExtensionToolContext;
    const result = await pi.tools.get("codemode")!.execute(
      "script-1",
      {
        code: `for (const command of ${JSON.stringify(commands)}) await tools.bash({ command });
try { await tools.bash({ command: "echo x > out" }); } catch (error) { return String(error.message); }`,
      },
      undefined,
      undefined,
      ctx,
    );
    expect(bashCalls(executor)).toEqual(commands);
    expect(JSON.stringify(result)).toContain("not a known read-only command:");
  });

  it("never analyzes fixed-allow user shell commands", async () => {
    const analyzer = fakeAnalyzer();
    const { pi, executor } = await startClassified(
      classConfig(
        { mode: "deny", sessionGrant: "never" },
        { mode: "allow", sessionGrant: "never" },
      ),
      analyzer,
    );
    const result = (await pi.handlers.get("user_bash")?.(
      {
        type: "user_bash",
        command: "echo human > out",
        cwd: "/work/project",
        excludeFromContext: false,
      } as never,
      context(),
    )) as UserBashEventResult;
    expect(result.result?.exitCode).toBe(0);
    expect(bashCalls(executor)).toEqual(["echo human > out"]);
    expect(analyzer.analyzed).toEqual([]);
  });

  it("refuses to start when a class policy has no analyzer", async () => {
    const pi = fakePi();
    await createPiSandboxExtension({
      cwd: "/work/project",
      provenance: {
        source: "local",
        configPath: "/etc/pi-sandbox/config.toml",
        modelsPath: "/etc/pi-sandbox/models.json",
      },
      workspaceSelection: { name: "host", source: "default" },
      userStateDir: "/home/test/.pi/agent",
      loadConfig: () =>
        Promise.resolve(
          classConfig(
            { mode: "deny", sessionGrant: "never" },
            { mode: "allow", sessionGrant: "never" },
          ),
        ),
      executor: fakeExecutor(),
    })(pi.api);
    await expect(pi.handlers.get("session_start")?.(undefined as never, context())).rejects.toThrow(
      "Pi Sandbox Bash command analyzer is not initialized",
    );
    expect(pi.tools.has("bash")).toBe(false);
  });

  it("audits the command class and registry version on Bash decisions only", async () => {
    const events: AuditEvent[] = [];
    const auditClient: AuditClient = createTestAuditClient(async (event) => {
      events.push(event);
      return Promise.resolve();
    });
    const base = classConfig(
      { mode: "deny", sessionGrant: "never" },
      { mode: "allow", sessionGrant: "never" },
    );
    const cfg = {
      ...base,
      audit: { enabled: true as const },
      tools: Object.fromEntries(
        Object.entries(base.tools).map(([name, policy]) => [name, { ...policy, audit: true }]),
      ),
    };
    const { pi } = await startClassified(cfg, realAnalyzer(), auditClient);
    await runBash(pi, "cd ~/project; sleep 0");
    await expect(runBash(pi, "echo > out")).rejects.toThrow("policy_denied");
    await executeTool(pi, "write", { path: "note.txt", content: "text" });
    const decisions = events
      .filter((event) => event.event === "tool_execution_intent" || event.event === "tool_denied")
      .map((event) => [
        event.tool,
        event.event,
        event.command_class,
        event.known_read_only_version,
      ]);
    expect(decisions).toEqual([
      ["bash", "tool_execution_intent", "known_read_only", 2],
      ["bash", "tool_denied", "unclassified", 2],
      ["write", "tool_execution_intent", undefined, undefined],
    ]);
    expect(
      events.filter(
        (event) =>
          event.event !== "tool_execution_intent" &&
          event.event !== "tool_denied" &&
          event.command_class !== undefined,
      ),
    ).toEqual([]);
  });
});
