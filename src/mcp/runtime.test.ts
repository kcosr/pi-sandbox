import { createTestAuditClient } from "../service/fixture.test-support.js";
import { describe, expect, it, vi } from "vitest";
import { validateToolArguments, type ToolCall } from "@earendil-works/pi-ai";
import type { StreamableHttpTransport } from "@earendil-works/pi-mcp";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { McpServerConfig } from "../domain/index.js";
import { PolicyEngine } from "../permissions/index.js";
import { ManagedMcpRuntime, type McpCatalogItem, type ManagedMcpOptions } from "./runtime.js";
import type { ManagedMcpPreferences } from "./preferences.js";
import { mcpSubject, matchesMcpPattern } from "./policy.js";
import { parseMcpConfig } from "../config/mcp.js";
import { resolveMcpServers } from "./resolve.js";
import { ToolAuditor } from "../audit/tools.js";
import type { AuditEvent } from "../audit/client.js";

const allow = { mode: "allow", sessionGrant: "never", audit: false } as const;
const config: McpServerConfig = {
  id: "docs",
  enabled: true,
  transport: "http",
  url: "https://example.com/mcp",
  headers: {},
  headersFromEnv: {},
  exposure: "direct",
  timeoutMs: 100,
  defaultPolicy: allow,
  toolRules: [],
};
const result = { content: [{ type: "text" as const, text: "ok" }], details: {} };
function item(
  name = "search",
  execute = vi.fn<ToolDefinition["execute"]>(() => Promise.resolve(result)),
): McpCatalogItem & { execute: typeof execute } {
  return {
    execute,
    tool: {
      name,
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      },
    },
    definition: {
      name: `mcp__docs__${name}`,
      label: name,
      description: "Search documents",
      parameters: { type: "object" },
      execute,
    },
  };
}
function setup(
  overrides: Partial<McpServerConfig> = {},
  selected: (name: string) => boolean = () => true,
  preferences?: ManagedMcpPreferences,
  autoEnableCodemode = overrides.exposure === "codemode",
  auditor?: ToolAuditor,
) {
  const connection = {
    state: "connected",
    getClient: vi.fn(() => Promise.resolve({})),
    prepareOAuth: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
  };
  const runtime = new ManagedMcpRuntime({
    cwd: "/work",
    servers: [
      {
        policy: { ...config, ...overrides } as McpServerConfig,
        status: "ready",
        url: "https://example.com/mcp",
      },
    ],
    selected,
    autoEnableCodemode,
    ...(preferences === undefined ? {} : { preferences }),
    getPolicy: () => policy,
    getAuditor: () => auditor,
  });
  const policy: PolicyEngine = new PolicyEngine({}, runtime.resolveSubject);
  runtime.serverChanged("docs", connection);
  return { runtime, policy, connection };
}
function context(select?: () => Promise<string | undefined>) {
  return {
    hasUI: select !== undefined,
    ui: { select },
    sessionManager: { getSessionId: () => "session" },
  } as unknown as Parameters<ToolDefinition["execute"]>[4];
}
function invoke(
  tool: ToolDefinition,
  query: unknown = "hello",
  select?: () => Promise<string | undefined>,
  signal?: AbortSignal,
) {
  return tool.execute("call", { query }, signal, undefined, context(select));
}

describe("managed MCP admission", () => {
  it.each(["direct", "codemode"] as const)(
    "authorizes and dispatches the same normalized snapshot with %s exposure",
    async (exposure) => {
      const submit = vi.fn(() => Promise.resolve());
      const auditor = new ToolAuditor(createTestAuditClient(submit), "/work", "/home/test");
      const { runtime, connection, policy } = setup(
        { exposure, defaultPolicy: { ...allow, mode: "ask", audit: true } },
        () => true,
        undefined,
        true,
        auditor,
      );
      const evaluate = vi.spyOn(policy, "evaluate");
      const source = item();
      const [tool] = runtime.adaptTools(
        "docs",
        [
          {
            ...source,
            tool: {
              ...source.tool,
              inputSchema: {
                type: "object",
                properties: {
                  query: { type: "string" },
                  count: { type: "integer", minimum: 1 },
                  tags: { type: "array", items: { type: "string" } },
                  optional: { type: "string" },
                },
                required: ["query", "count", "tags"],
                additionalProperties: false,
              },
            },
          },
        ],
        connection,
      );
      const original = { query: null, count: "3.5", tags: "one", optional: null };
      // Exercise Pi's actual public validator before entering the managed wrapper.
      const normalized = validateToolArguments(tool!, {
        type: "toolCall",
        id: "call",
        name: tool!.name,
        arguments: original,
      }) as { query: string; count: number; tags: string[] };
      const expected = { query: "null", count: 3, tags: ["one"] };
      expect(normalized).toEqual(expected);
      expect(original).toEqual({ query: null, count: "3.5", tags: "one", optional: null });
      let approve!: (value: string) => void;
      const select = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            approve = resolve;
          }),
      );
      const work = tool!.execute("call", normalized, undefined, undefined, context(select));
      await vi.waitFor(() => expect(select).toHaveBeenCalledOnce());
      const request = evaluate.mock.calls[0]![0];
      expect(request.arguments).toEqual(expected);
      expect(Object.isFrozen(request.arguments)).toBe(true);
      expect(Object.isFrozen(request.arguments.tags)).toBe(true);
      expect(select).toHaveBeenCalledWith(
        expect.stringContaining(JSON.stringify(request.arguments)),
        ["Allow once", "Deny"],
        expect.objectContaining({ signal: expect.any(AbortSignal) as AbortSignal }),
      );
      expect(source.execute).not.toHaveBeenCalled();
      normalized.count = 99;
      normalized.tags.push("changed while waiting");
      original.tags = "changed transcript input";
      approve("Allow once");
      await work;
      expect(source.execute).toHaveBeenCalledOnce();
      expect(source.execute.mock.calls[0]![1]).toBe(request.arguments);
      expect(source.execute.mock.calls[0]![1]).toEqual(expected);
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({ event: "tool_execution_intent", approval_source: "prompt" }),
      );
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({ event: "tool_completed", outcome: "success" }),
      );
      await runtime.close();
    },
  );

  it("keeps format, reference, and nullable schemas consistent with Pi validation", async () => {
    const { runtime, connection } = setup({ defaultPolicy: { ...allow, mode: "ask" } });
    const source = item();
    const [tool] = runtime.adaptTools(
      "docs",
      [
        {
          ...source,
          tool: {
            ...source.tool,
            inputSchema: {
              type: "object",
              properties: {
                email: { type: "string", format: "email" },
                nested: { $ref: "#/$defs/nested" },
                nullable: { anyOf: [{ type: "string" }, { type: "null" }] },
              },
              required: ["email", "nested", "nullable"],
              $defs: {
                nested: {
                  type: "object",
                  properties: { count: { type: "integer" } },
                  required: ["count"],
                  additionalProperties: false,
                },
              },
              additionalProperties: false,
            },
          },
        },
      ],
      connection,
    );
    const valid = { email: "person@example.test", nested: { count: "2" }, nullable: null };
    const normalize = (args: ToolCall["arguments"]): Record<string, unknown> =>
      validateToolArguments(tool!, {
        type: "toolCall",
        id: "call",
        name: tool!.name,
        arguments: args,
      }) as Record<string, unknown>;
    const select = vi.fn(() => Promise.resolve("Allow once"));
    await tool!.execute("call", normalize(valid), undefined, undefined, context(select));
    expect(source.execute.mock.calls[0]![1]).toEqual({
      email: "person@example.test",
      nested: { count: 2 },
      nullable: null,
    });
    for (const invalid of [
      { ...valid, email: "invalid", nested: { count: 2 } },
      { ...valid, nested: { count: "invalid" } },
      { ...valid, nested: { count: 2, unknown: true } },
    ]) {
      expect(() => normalize(invalid)).toThrow("Validation failed");
      // Calling the wrapper directly cannot evade the second, non-coercing gate.
      await expect(
        tool!.execute("call", invalid, undefined, undefined, context(select)),
      ).rejects.toThrow("Invalid MCP tool arguments");
    }
    expect(select).toHaveBeenCalledOnce();
    expect(source.execute).toHaveBeenCalledOnce();
    await runtime.close();
  });

  it("retains deferred discovery metadata through admission, approval and audit wrappers", async () => {
    const submit = vi.fn(() => Promise.resolve());
    const auditor = new ToolAuditor(createTestAuditClient(submit), "/work", "/home/test");
    const { runtime, connection } = setup(
      { exposure: "codemode", defaultPolicy: { ...allow, mode: "ask", audit: true } },
      () => true,
      undefined,
      true,
      auditor,
    );
    const source = item();
    const namespace = {
      name: "mcp__docs",
      aliases: ["docs", "reference"],
      description: "Reference documents",
      instructions: "Query the documentation index first.",
    };
    const reachesTools = vi.fn(() => ["mcp__docs__search"]);
    const outputSchema = { type: "array", items: { type: "string" } };
    const [tool] = runtime.adaptTools(
      "docs",
      [{ ...source, definition: { ...source.definition, namespace, reachesTools, outputSchema } }],
      connection,
    );
    expect(tool).toMatchObject({ exposure: "deferred", namespace, outputSchema });
    expect(tool!.reachesTools).toBe(reachesTools);
    expect(tool!.reachesTools!({ query: "hello" })).toEqual(["mcp__docs__search"]);
    expect(source.execute).not.toHaveBeenCalled();
    await expect(invoke(tool!)).rejects.toThrow("no_ui");
    expect(source.execute).not.toHaveBeenCalled();
    const select = vi.fn(() => Promise.resolve("Allow once"));
    await invoke(tool!, "hello", select);
    expect(select).toHaveBeenCalledOnce();
    expect(source.execute).toHaveBeenCalledOnce();
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ event: "tool_completed", outcome: "success" }),
    );
    await runtime.close();
  });
  it.each([
    ["array", ["first", { second: 2 }]],
    ["string", "text"],
    ["number", 7],
    ["boolean", false],
    ["null", null],
  ])("preserves %s MCP structured content without replacing it with text", async (_name, value) => {
    const { runtime, connection } = setup();
    const response = { ...result, structuredContent: value };
    const execute = vi.fn<ToolDefinition["execute"]>(() => Promise.resolve(response));
    const [tool] = runtime.adaptTools("docs", [item("search", execute)], connection);
    expect(await invoke(tool!)).toBe(response);
    await runtime.close();
  });
  it("wraps raw identities, validates arguments, and dispatches a frozen snapshot", async () => {
    const { runtime, connection } = setup();
    const source = item();
    const [tool] = runtime.adaptTools("docs", [source], connection);
    await invoke(tool!);
    expect(source.execute).toHaveBeenCalledTimes(1);
    expect(Object.isFrozen(vi.mocked(source.execute).mock.calls[0]![1])).toBe(true);
    await expect(invoke(tool!, {})).rejects.toThrow("Invalid MCP tool arguments");
    expect(source.execute).toHaveBeenCalledTimes(1);
  });
  it.each(["deny", "disabled"] as const)("never dispatches %s tools", async (mode) => {
    const { runtime, connection } = setup({ defaultPolicy: { ...allow, mode } });
    const source = item();
    const [tool] = runtime.adaptTools("docs", [source], connection);
    expect(tool!.exposure).toBe(mode === "disabled" ? "hidden" : "direct");
    expect(runtime.resolveSubject(mcpSubject("docs", "search"))?.policy.mode).toBe(mode);
    await expect(invoke(tool!)).rejects.toThrow(
      mode === "disabled" ? "MCP tool denied: disabled" : "MCP tool denied: policy_denied",
    );
    expect(source.execute).not.toHaveBeenCalled();
  });
  it("asks per raw tool and never grants an entire matching wildcard", async () => {
    const { runtime, connection, policy } = setup({
      toolRules: [{ ...allow, match: "*", mode: "ask", sessionGrant: "offer" }],
    });
    const first = item("first"),
      second = item("second");
    const tools = runtime.adaptTools("docs", [first, second], connection);
    const select = vi.fn(() => Promise.resolve("Allow for session"));
    await invoke(tools[0]!, "one", select);
    await invoke(tools[0]!, "two", select);
    expect(select).toHaveBeenCalledTimes(1);
    expect(policy.hasSessionGrant(mcpSubject("docs", "first"))).toBe(true);
    await expect(invoke(tools[1]!)).rejects.toThrow("no_ui");
    expect(second.execute).not.toHaveBeenCalled();
  });
  it("rejects an approval when catalog metadata changes while the prompt is open", async () => {
    const { runtime, connection, policy } = setup({
      defaultPolicy: { ...allow, mode: "ask", sessionGrant: "offer" },
    });
    const source = item();
    const [tool] = runtime.adaptTools("docs", [source], connection);
    let approve!: (value: string) => void;
    const select = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          approve = resolve;
        }),
    );
    const work = invoke(tool!, "hello", select);
    await vi.waitFor(() => expect(select).toHaveBeenCalled());
    runtime.adaptTools(
      "docs",
      [{ ...source, tool: { ...source.tool, description: "changed" } }],
      connection,
    );
    approve("Allow for session");
    await expect(work).rejects.toThrow("denied");
    expect(source.execute).not.toHaveBeenCalled();
    expect(policy.hasSessionGrant(mcpSubject("docs", "search"))).toBe(false);
  });
  it("keeps unchanged grants, tombstones removed tools, and invalidates on reconnect", async () => {
    const { runtime, connection, policy } = setup({
      defaultPolicy: { ...allow, mode: "ask", sessionGrant: "offer" },
    });
    const source = item();
    const [tool] = runtime.adaptTools("docs", [source], connection);
    await invoke(tool!, "hello", () => Promise.resolve("Allow for session"));
    runtime.adaptTools("docs", [source], connection);
    expect(policy.hasSessionGrant(mcpSubject("docs", "search"))).toBe(true);
    runtime.adaptTools("docs", [], connection);
    await expect(invoke(tool!)).rejects.toThrow("changed or unavailable");
    runtime.adaptTools("docs", [source], connection);
    expect(policy.hasSessionGrant(mcpSubject("docs", "search"))).toBe(false);
    connection.state = "disconnected";
    runtime.serverChanged("docs", connection);
    await expect(invoke(tool!)).rejects.toThrow("changed or unavailable");
  });
  it("rejects the whole duplicate/malformed catalog without retaining old authority", async () => {
    const { runtime, connection } = setup();
    const source = item();
    const [old] = runtime.adaptTools("docs", [source], connection);
    expect(() => runtime.adaptTools("docs", [item("new"), item("new")], connection)).toThrow(
      "Invalid MCP catalog",
    );
    await expect(invoke(old!)).rejects.toThrow("changed or unavailable");
    expect(runtime.resolveSubject(mcpSubject("docs", "new"))).toBeUndefined();
  });
  it("cannot widen initial tool selection through a late registration", async () => {
    const { runtime, connection } = setup({}, () => false);
    const source = item();
    const [tool] = runtime.adaptTools("docs", [source], connection);
    expect(tool!.exposure).toBe("hidden");
    await expect(invoke(tool!)).rejects.toThrow("changed or unavailable");
    expect(source.execute).not.toHaveBeenCalled();
  });
  it.each([
    { codemode: true, selected: true, expected: "codemode" },
    { codemode: false, selected: true, expected: "hidden" },
    { codemode: true, selected: false, expected: "hidden" },
  ])(
    "keeps demoted direct tools behind Code Mode ($expected)",
    async ({ codemode, selected, expected }) => {
      const submit = vi.fn(() => Promise.resolve());
      const auditor = new ToolAuditor(createTestAuditClient(submit), "/work", "/home/test");
      const { runtime, connection } = setup(
        { defaultPolicy: { ...allow, mode: "ask", audit: true } },
        () => selected,
        undefined,
        codemode,
        auditor,
      );
      const source = item();
      const [tool] = runtime.adaptTools(
        "docs",
        [
          {
            tool: {
              name: "search",
              inputSchema: {
                type: "object",
                properties: { $vectorSearch: { type: "string" } },
              },
            },
            definition: { ...source.definition, exposure: "codemode" },
          },
        ],
        connection,
      );
      expect(tool!.exposure).toBe(expected);
      const select = vi.fn(() => Promise.resolve("Allow once"));
      const call = tool!.execute(
        "call",
        { $vectorSearch: "find" },
        undefined,
        undefined,
        context(select),
      );
      if (expected === "hidden") {
        expect(runtime.resolveSubject(mcpSubject("docs", "search"))).toBeUndefined();
        await expect(call).rejects.toThrow("changed or unavailable");
        expect(select).not.toHaveBeenCalled();
        expect(source.execute).not.toHaveBeenCalled();
      } else {
        await call;
        expect(select).toHaveBeenCalledOnce();
        expect(source.execute).toHaveBeenCalledOnce();
        expect(submit).toHaveBeenCalledWith(expect.objectContaining({ mcp_tool: "search" }));
      }
    },
  );
  it("marks code-mode exposure deferred and uses ordered original-name rules", () => {
    const { runtime, connection } = setup({
      exposure: "codemode",
      toolRules: [
        { ...allow, match: "secret*", mode: "disabled" },
        { ...allow, match: "*", mode: "deny" },
      ],
    });
    const tools = runtime.adaptTools("docs", [item("search"), item("secret")], connection);
    expect(tools.map((tool) => tool.exposure)).toEqual(["deferred", "hidden"]);
  });
  it("ends waiting approvals on shutdown without dispatch or a recreated grant", async () => {
    const { runtime, connection, policy } = setup({
      defaultPolicy: { ...allow, mode: "ask", sessionGrant: "offer" },
    });
    const source = item();
    const [tool] = runtime.adaptTools("docs", [source], connection);
    let approve!: (value: string) => void;
    const select = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          approve = resolve;
        }),
    );
    const work = invoke(tool!, "hello", select);
    const rejection = expect(work).rejects.toThrow("denied");
    await vi.waitFor(() => expect(select).toHaveBeenCalled());
    await runtime.close();
    approve("Allow for session");
    await rejection;
    expect(source.execute).not.toHaveBeenCalled();
    expect(policy.hasSessionGrant(mcpSubject("docs", "search"))).toBe(false);
  });
  it("rejects excess parallel dispatches instead of queueing them", async () => {
    const { runtime, connection } = setup();
    let finish!: (value: typeof result) => void;
    const execute = vi.fn(
      () =>
        new Promise<typeof result>((resolve) => {
          finish = resolve;
        }),
    );
    // Each call shares the same completion so all sixteen settle together.
    const pending = new Promise<typeof result>((resolve) => {
      finish = resolve;
    });
    execute.mockImplementation(() => pending);
    const [tool] = runtime.adaptTools("docs", [item("search", execute)], connection);
    const calls = Array.from({ length: 16 }, () => invoke(tool!));
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(16));
    await expect(invoke(tool!)).rejects.toThrow("busy");
    finish(result);
    await Promise.all(calls);
  });
  it("reports unavailable stdio executables without admitting them to the upstream factory", () => {
    const transport = vi.fn(() => {
      throw new Error("unavailable executable must not start");
    });
    const runtime = new ManagedMcpRuntime({
      cwd: "/work",
      servers: [
        { policy: config, status: "ready", url: config.url },
        {
          policy: {
            id: "local",
            enabled: true,
            transport: "stdio",
            command: "/missing/server",
            args: [],
            env: {},
            envFromEnv: { TOKEN: "PRIVATE_TOKEN" },
            exposure: "direct",
            timeoutMs: 60000,
            defaultPolicy: allow,
            toolRules: [],
          },
          status: "executable-unavailable",
        },
      ],
      selected: () => true,
      getPolicy: () => undefined,
      getAuditor: () => undefined,
      transportFactory: transport,
    });
    let options!: ManagedMcpOptions;
    runtime.extension((value) => {
      options = value;
      return () => {};
    });
    expect(options.loadConfig()).toMatchObject({ servers: [{ name: "docs" }] });
    expect(options.loadConfig().servers).toHaveLength(1);
    expect(() => options.createTransport({ name: "local" })).toThrow("unavailable");
    expect(transport).not.toHaveBeenCalled();
    expect(runtime.diagnostics("local")).toBe(
      "MCP servers (host execution)\nlocal: stdio, direct, executable-unavailable",
    );
  });
  it("passes only managed hooks/configuration to the upstream factory", () => {
    const { runtime } = setup();
    let options!: ManagedMcpOptions;
    runtime.extension((value) => {
      options = value;
      return () => {};
    });
    expect(options).toMatchObject({
      toolsOnly: true,
      authentication: false,
      management: { exposures: ["direct", "hidden"], persistenceLabel: "saved for this user" },
      serverLogging: false,
      allowRegisteredServers: false,
      resultMode: "inline",
    });
    expect(options.loadConfig()).toMatchObject({
      autoEnableCodemode: false,
      errors: [],
      servers: [{ name: "docs", source: "managed-policy" }],
    });
  });
});

describe("MCP identity approval layers", () => {
  it.each(["direct", "codemode"] as const)(
    "preserves approval, global audit and revision-scoped grants with %s exposure",
    async (exposure) => {
      const submit = vi.fn(() => Promise.resolve());
      const auditor = new ToolAuditor(createTestAuditClient(submit), "/work", "/home/test");
      const server: McpServerConfig = {
        ...config,
        exposure,
        toolRules: [{ match: "mutate_*", ...allow, audit: true }],
        policyLayers: [{ toolRules: [{ match: "mutate_*", mode: "ask", sessionGrant: "offer" }] }],
      };
      const [resolved] = await resolveMcpServers({ servers: { docs: server } }, {}, () => {
        throw new Error("HTTP policy resolution must not need an account lookup");
      });
      expect(resolved!.status).toBe("ready");
      expect(resolved!.policy.policyLayers).toBe(server.policyLayers);
      const { runtime, connection, policy } = setup(
        resolved!.policy,
        () => true,
        undefined,
        true,
        auditor,
      );
      const first = item("mutate_first");
      const second = item("mutate_second");
      const plain = item("read_plain");
      try {
        const tools = runtime.adaptTools("docs", [first, second, plain], connection);
        expect(tools.map((tool) => tool.exposure)).toEqual(
          Array.from({ length: 3 }, () => (exposure === "codemode" ? "deferred" : "direct")),
        );
        expect(runtime.resolveSubject(mcpSubject("docs", first.tool.name))?.policy).toEqual({
          mode: "ask",
          sessionGrant: "offer",
          audit: true,
        });
        await expect(invoke(tools[0]!)).rejects.toThrow("no_ui");
        expect(first.execute).not.toHaveBeenCalled();
        const select = vi.fn(() => Promise.resolve("Allow for session"));
        await invoke(tools[0]!, "first", select);
        await invoke(tools[0]!, "next");
        expect(select).toHaveBeenCalledOnce();
        expect(policy.hasSessionGrant(mcpSubject("docs", first.tool.name))).toBe(true);
        await expect(invoke(tools[1]!)).rejects.toThrow("no_ui");
        expect(second.execute).not.toHaveBeenCalled();
        expect(submit).toHaveBeenCalledWith(
          expect.objectContaining({
            event: "tool_completed",
            mcp_server: "docs",
            mcp_tool: first.tool.name,
            outcome: "success",
          }),
        );
        expect(runtime.diagnostics("docs")).toContain("identity override (global audit: mutate_*)");
        submit.mockClear();
        await invoke(tools[2]!);
        expect(plain.execute).toHaveBeenCalledOnce();
        expect(submit).not.toHaveBeenCalled();

        const fresh = item("mutate_new");
        const expanded = runtime.adaptTools("docs", [first, second, plain, fresh], connection);
        expect(policy.hasSessionGrant(mcpSubject("docs", first.tool.name))).toBe(true);
        await expect(invoke(expanded[3]!)).rejects.toThrow("no_ui");
        expect(fresh.execute).not.toHaveBeenCalled();
        const changed = { ...first, tool: { ...first.tool, description: "new catalog revision" } };
        const revised = runtime.adaptTools("docs", [changed, second, plain, fresh], connection);
        expect(policy.hasSessionGrant(mcpSubject("docs", first.tool.name))).toBe(false);
        await expect(invoke(tools[0]!)).rejects.toThrow("changed or unavailable");
        await expect(invoke(revised[0]!)).rejects.toThrow("no_ui");
        expect(first.execute).toHaveBeenCalledTimes(2);
        await invoke(revised[0]!, "fresh approval", () => Promise.resolve("Allow once"));
        expect(first.execute).toHaveBeenCalledTimes(3);
      } finally {
        await runtime.close();
      }
    },
  );

  it.each(["direct", "codemode"] as const)(
    "enforces joined allow/deny/disabled policies at %s admission and dispatch",
    async (exposure) => {
      const { runtime, connection } = setup(
        {
          exposure,
          policyLayers: [
            {
              defaultPolicy: { mode: "disabled", sessionGrant: "never" },
              toolRules: [{ match: "read_*", mode: "deny", sessionGrant: "never" }],
            },
            { toolRules: [{ match: "read_public", mode: "allow", sessionGrant: "never" }] },
          ],
        },
        () => true,
        undefined,
        true,
      );
      const publicTool = item("read_public");
      const privateTool = item("read_private");
      const hiddenTool = item("secret");
      try {
        const tools = runtime.adaptTools("docs", [publicTool, privateTool, hiddenTool], connection);
        const admittedExposure = exposure === "codemode" ? "deferred" : "direct";
        expect(tools.map((tool) => tool.exposure)).toEqual([
          admittedExposure,
          admittedExposure,
          "hidden",
        ]);
        await invoke(tools[0]!);
        expect(publicTool.execute).toHaveBeenCalledOnce();
        const select = vi.fn(() => Promise.resolve("Allow once"));
        for (const tool of tools.slice(1))
          await expect(invoke(tool, "blocked", select)).rejects.toThrow("denied");
        expect(select).not.toHaveBeenCalled();
        expect(privateTool.execute).not.toHaveBeenCalled();
        expect(hiddenTool.execute).not.toHaveBeenCalled();
        const added = item("read_added");
        const refreshed = runtime.adaptTools(
          "docs",
          [publicTool, privateTool, hiddenTool, added],
          connection,
        );
        await expect(invoke(refreshed[3]!)).rejects.toThrow("denied");
        expect(added.execute).not.toHaveBeenCalled();
      } finally {
        await runtime.close();
      }
    },
  );
});

function factoryOptions(runtime: ManagedMcpRuntime): ManagedMcpOptions {
  let options!: ManagedMcpOptions;
  runtime.extension((value) => {
    options = value;
    return () => {};
  });
  return options;
}
describe("MCP presentation preferences", () => {
  it.each([true, false])(
    "keeps administrator-disabled servers unavailable with saved enabled=%s",
    async (enabled) => {
      const preferences: ManagedMcpPreferences = {
        autoEnableCodemode: true,
        server: () => ({ enabled, exposure: "direct" }),
        update: vi.fn(async () => {}),
      };
      const transportFactory = vi.fn();
      const servers = await resolveMcpServers(
        {
          servers: {
            docs: {
              ...config,
              enabled: false,
              bearerTokenFromEnv: "MISSING_DISABLED_CREDENTIAL",
              policyLayers: [
                { defaultPolicy: { mode: "allow", sessionGrant: "never" }, toolRules: [] },
              ],
            },
          },
        },
        {},
        () => {
          throw new Error("disabled server must not resolve identity");
        },
      );
      expect(servers[0]!.status).toBe("disabled");
      const runtime = new ManagedMcpRuntime({
        cwd: "/work",
        servers,
        preferences,
        selected: () => true,
        autoEnableCodemode: true,
        getPolicy: () => undefined,
        getAuditor: () => undefined,
        transportFactory,
      });
      const options = factoryOptions(runtime);
      expect(options.loadConfig().servers).toEqual([]);
      expect(() => options.createTransport({ name: "docs" })).toThrow("unavailable");
      await expect(
        options.management.updateConfig({ name: "docs" }, { enabled: true }),
      ).rejects.toThrow("unavailable");
      const connection = {
        state: "connected",
        getClient: vi.fn(() => Promise.resolve({})),
        prepareOAuth: vi.fn(() => Promise.resolve()),
        close: vi.fn(() => Promise.resolve()),
      };
      expect(() => runtime.adaptTools("docs", [item()], connection)).toThrow("unavailable");
      expect(runtime.diagnostics("docs")).toContain("disabled by administrator");
      expect(runtime.diagnostics("docs")).not.toContain("disabled by user");
      expect(preferences.update).not.toHaveBeenCalled();
      expect(transportFactory).not.toHaveBeenCalled();
      await runtime.close();
    },
  );

  it("honors only enabled/exposure preferences while retaining managed connections", () => {
    const preferences: ManagedMcpPreferences = {
      autoEnableCodemode: false,
      server: () => ({ enabled: false, exposure: "hidden" }),
      update: vi.fn(async () => {}),
    };
    const { runtime } = setup({}, () => true, preferences, true);
    const options = factoryOptions(runtime);
    expect(options.loadConfig()).toMatchObject({
      autoEnableCodemode: false,
      servers: [
        {
          name: "docs",
          config: { enabled: false, exposure: "hidden", url: "https://example.com/mcp" },
        },
      ],
    });
    expect(() => options.createTransport({ name: "docs" })).toThrow("unavailable");
    expect(options.management.exposures).toEqual(["direct", "codemode", "hidden"]);
  });
  it.each([{ enabled: false }, { exposure: "hidden" as const }, { exposure: "codemode" as const }])(
    "revokes pending approvals and stale wrappers after a menu change: %j",
    async (patch) => {
      const { runtime, connection, policy } = setup(
        { defaultPolicy: { ...allow, mode: "ask", sessionGrant: "offer" } },
        () => true,
        undefined,
        true,
      );
      const source = item();
      const [tool] = runtime.adaptTools("docs", [source], connection);
      let approve!: (value: string) => void;
      const select = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            approve = resolve;
          }),
      );
      const work = invoke(tool!, "hello", select);
      await vi.waitFor(() => expect(select).toHaveBeenCalled());
      await factoryOptions(runtime).management.updateConfig({ name: "docs" }, patch);
      approve("Allow for session");
      await expect(work).rejects.toThrow("denied");
      expect(policy.hasSessionGrant(mcpSubject("docs", "search"))).toBe(false);
      expect(source.execute).not.toHaveBeenCalled();
      const [replacement] = runtime.adaptTools("docs", [source], connection);
      expect(replacement!.exposure).toBe(
        "exposure" in patch && patch.exposure === "codemode" ? "deferred" : "hidden",
      );
      await expect(invoke(tool!)).rejects.toThrow("changed or unavailable");
    },
  );
  it("keeps current state when saving fails and refuses changes after shutdown", async () => {
    const preferences: ManagedMcpPreferences = {
      autoEnableCodemode: true,
      server: () => ({}),
      update: vi.fn(() => Promise.reject(new Error("save failed"))),
    };
    const { runtime, connection } = setup({}, () => true, preferences);
    const source = item();
    const [tool] = runtime.adaptTools("docs", [source], connection);
    const options = factoryOptions(runtime);
    await expect(
      options.management.updateConfig({ name: "docs" }, { enabled: false }),
    ).rejects.toThrow("save failed");
    await invoke(tool!);
    await expect(
      options.management.updateConfig({ name: "docs" }, { exposure: "codemode" }),
    ).rejects.toThrow("unavailable");
    await expect(
      options.management.updateConfig({ name: "rogue" }, { enabled: true }),
    ).rejects.toThrow("unavailable");
    await runtime.close();
    await expect(
      options.management.updateConfig({ name: "docs" }, { enabled: true }),
    ).rejects.toThrow("unavailable");
    expect(preferences.update).toHaveBeenCalledTimes(1);
  });
});

describe("MCP wildcard matching", () => {
  it.each([
    ["*", "a*b", true],
    ["*a", "*ba", true],
    ["search_*", "search_docs", true],
    ["search_*", "Search_docs", false],
    ["a*b*c", "abxc", true],
    ["a*b*c", "abxd", false],
    ["read", "read_more", false],
  ])("matches %s against %s", (pattern, value, expected) => {
    expect(matchesMcpPattern(pattern, value)).toBe(expected);
  });
});

describe("MCP dispatch lifecycle", () => {
  it("prepares the OAuth session before approval and rejects a withdrawn admission", async () => {
    const { runtime, connection } = setup({
      oauth: { clientId: "managed" },
      defaultPolicy: { ...allow, mode: "ask" },
    });
    const source = item();
    const [tool] = runtime.adaptTools("docs", [source], connection);
    const select = vi.fn(() => {
      expect(connection.prepareOAuth).toHaveBeenCalledOnce();
      return Promise.resolve("Allow once");
    });
    await expect(invoke(tool!, "first", select)).resolves.toEqual(result);

    connection.prepareOAuth.mockImplementationOnce(() => {
      runtime.serverChanged("docs", { ...connection, state: "disconnected" });
      return Promise.resolve();
    });
    await expect(invoke(tool!, "stale", select)).rejects.toThrow("make a fresh call");
    expect(select).toHaveBeenCalledOnce();
    expect(source.execute).toHaveBeenCalledOnce();
  });

  it("reports preparation failures without asking for approval", async () => {
    const { runtime, connection } = setup({
      oauth: { clientId: "managed" },
      defaultPolicy: { ...allow, mode: "ask" },
    });
    const source = item();
    const [tool] = runtime.adaptTools("docs", [source], connection);
    const select = vi.fn(() => Promise.resolve("Allow once"));
    connection.prepareOAuth.mockRejectedValueOnce(new Error("private endpoint"));
    await expect(invoke(tool!, "query", select)).rejects.toThrow(/^MCP server unavailable$/);
    expect(select).not.toHaveBeenCalled();
    expect(source.execute).not.toHaveBeenCalled();
  });

  it("lets a cancelled call leave while its OAuth preparation settles", async () => {
    const { runtime, connection } = setup({ oauth: { clientId: "managed" } });
    const source = item();
    const [tool] = runtime.adaptTools("docs", [source], connection);
    const controller = new AbortController();
    let finish!: () => void;
    const preparing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    connection.prepareOAuth.mockReturnValueOnce(preparing);
    const call = invoke(tool!, "query", undefined, controller.signal);
    try {
      expect(connection.prepareOAuth).toHaveBeenCalledOnce();
      controller.abort();
      await expect(call).rejects.toThrow("cancelled");
      expect(source.execute).not.toHaveBeenCalled();
    } finally {
      finish();
    }
  });

  it("skips proactive OAuth preparation while another tool call is active", async () => {
    const { runtime, connection } = setup({ oauth: { clientId: "managed" }, timeoutMs: 5000 });
    const source = item();
    let finish!: () => void;
    source.execute.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(result);
        }),
    );
    const [tool] = runtime.adaptTools("docs", [source], connection);
    const first = invoke(tool!, "first");
    try {
      await vi.waitFor(() => expect(source.execute).toHaveBeenCalledOnce());
      await expect(invoke(tool!, "peer")).resolves.toEqual(result);
      expect(connection.prepareOAuth).toHaveBeenCalledOnce();
    } finally {
      finish?.();
      await first;
    }
  });

  it("waits for OAuth connection cleanup on shutdown", async () => {
    const { runtime, connection } = setup({ oauth: { clientId: "managed" } });
    let completeCleanup!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      completeCleanup = resolve;
    });
    connection.close.mockReturnValueOnce(cleanup);
    let closed = false;
    const closing = runtime.close().then(() => {
      closed = true;
    });
    try {
      expect(connection.close).toHaveBeenCalledOnce();
      await Promise.resolve();
      expect(closed).toBe(false);
    } finally {
      completeCleanup();
      await closing;
    }
  });

  it("accepts shutdown withdrawal while rejecting late nonempty publication", async () => {
    const { runtime, connection } = setup();
    runtime.adaptTools("docs", [item()], connection);
    await runtime.close();
    expect(runtime.adaptTools("docs", [], connection)).toEqual([]);
    expect(() => runtime.adaptTools("docs", [item()], connection)).toThrow("unavailable");
  });

  it("applies an absolute dispatch deadline and reports a typed timeout", async () => {
    const { runtime, connection } = setup({ timeoutMs: 10 });
    const execute: ToolDefinition["execute"] = async (_id, _args, signal) =>
      new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(new Error("fixture aborted")), {
          once: true,
        });
      });
    const source = item();
    const [tool] = runtime.adaptTools(
      "docs",
      [{ ...source, definition: { ...source.definition, execute } }],
      connection,
    );
    await expect(invoke(tool!)).rejects.toMatchObject({ code: "timeout" });
  });
  it("shares one approval mutex between built-in and dynamically admitted MCP subjects", async () => {
    const { runtime, connection } = setup({ defaultPolicy: { ...allow, mode: "ask" } });
    runtime.adaptTools("docs", [item()], connection);
    const engine = new PolicyEngine(
      { write: { mode: "ask", sessionGrant: "never" } },
      runtime.resolveSubject,
    );
    const { prepareApprovalRequest } = await import("../permissions/index.js");
    let finish!: (value: "allow_once") => void;
    const prompt = vi.fn(
      () =>
        new Promise<"allow_once">((resolve) => {
          finish = resolve;
        }),
    );
    const first = engine.evaluate(
      prepareApprovalRequest({ subject: "write", display: "write", arguments: {} }),
      { ui: { prompt } },
    );
    const second = engine.evaluate(
      prepareApprovalRequest({
        subject: mcpSubject("docs", "search"),
        display: "search",
        arguments: {},
      }),
      { ui: { prompt } },
    );
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    finish("allow_once");
    await first;
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    finish("allow_once");
    await second;
  });
});

describe("HTTP dispatch and protocol cleanup", () => {
  it("sends a refreshed OAuth request under one approval and audit intent", async () => {
    const submit = vi.fn<(event: AuditEvent) => Promise<void>>(() => Promise.resolve());
    const auditor = new ToolAuditor(createTestAuditClient(submit), "/work", "/home/test");
    const { runtime, connection } = setup(
      {
        oauth: { clientId: "sandbox" },
        timeoutMs: 2_000,
        defaultPolicy: { mode: "ask", sessionGrant: "never", audit: true },
      },
      undefined,
      undefined,
      false,
      auditor,
    );
    let token = "previous";
    const refresh = vi.fn(() => {
      token = "refreshed";
      return Promise.resolve();
    });
    const auth = { token: () => Promise.resolve(token), onUnauthorized: refresh };
    const transport = factoryOptions(runtime).createTransport({ name: "docs" }, "/work", auth);
    const sent: Array<{ body: unknown; authorization: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>((_url, init) => {
        sent.push({
          body: init?.body,
          authorization: new Headers(init?.headers).get("authorization"),
        });
        return Promise.resolve(
          sent.length === 1
            ? new Response(null, {
                status: 401,
                headers: { "WWW-Authenticate": 'Bearer realm="broker"' },
              })
            : Response.json({ jsonrpc: "2.0", id: 1, result }),
        );
      }),
    );
    try {
      await transport.start();
      const source = item(
        "search",
        vi.fn<ToolDefinition["execute"]>(async (_id, params, signal) => {
          await transport.send(
            { jsonrpc: "2.0", id: 1, method: "tools/call", params },
            signal === undefined ? undefined : { signal },
          );
          return result;
        }),
      );
      const [tool] = runtime.adaptTools("docs", [source], connection);
      const select = vi.fn(() => Promise.resolve("Allow once"));
      await expect(invoke(tool!, "approved", select)).resolves.toEqual(result);
      expect(select).toHaveBeenCalledOnce();
      expect(refresh).toHaveBeenCalledOnce();
      expect(sent.map(({ authorization }) => authorization)).toEqual([
        "Bearer previous",
        "Bearer refreshed",
      ]);
      expect(sent[1]!.body).toBe(sent[0]!.body);
      expect(
        submit.mock.calls.flat().filter((event) => event.event === "tool_execution_intent"),
      ).toHaveLength(1);
    } finally {
      await runtime.close();
      await auditor.end();
      vi.unstubAllGlobals();
    }
  });

  it("never retries a tool call after HTTP 403 even with multiple auth challenges", async () => {
    const { runtime, connection } = setup({
      oauth: { clientId: "sandbox" },
      timeoutMs: 2_000,
    });
    const onUnauthorized = vi.fn(() => Promise.resolve());
    const auth = { token: () => Promise.resolve("previous"), onUnauthorized };
    const transport = factoryOptions(runtime).createTransport({ name: "docs" }, "/work", auth);
    const sent: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>((_url, init) => {
        sent.push(init?.body);
        return Promise.resolve(
          new Response(null, {
            status: 403,
            headers: {
              "WWW-Authenticate":
                'Basic realm="proxy", Bearer error="insufficient_scope", scope="broker"',
            },
          }),
        );
      }),
    );
    try {
      await transport.start();
      const source = item(
        "search",
        vi.fn<ToolDefinition["execute"]>(async (_id, params, signal) => {
          await transport.send(
            { jsonrpc: "2.0", id: 1, method: "tools/call", params },
            signal === undefined ? undefined : { signal },
          );
          return result;
        }),
      );
      const [tool] = runtime.adaptTools("docs", [source], connection);
      await expect(invoke(tool!)).rejects.toMatchObject({ code: "error" });
      expect(onUnauthorized).toHaveBeenCalledOnce();
      expect(sent).toHaveLength(1);
    } finally {
      await runtime.close();
      vi.unstubAllGlobals();
    }
  });

  it("preserves the MCP request signal so cancelled sends never reach the HTTP endpoint", async () => {
    const { runtime } = setup();
    const transport = factoryOptions(runtime).createTransport({ name: "docs" });
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(new Response(null, { status: 202 })),
    );
    vi.stubGlobal("fetch", fetch);
    try {
      await transport.start();
      await expect(
        transport.send(
          { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
          { signal: AbortSignal.abort() },
        ),
      ).rejects.toThrow();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await runtime.close();
      vi.unstubAllGlobals();
    }
  });
  it("passes configured bearer credentials through to the HTTP transport without diagnostic disclosure", async () => {
    const parsed = parseMcpConfig(
      {
        servers: {
          docs: {
            enabled: true,
            transport: "http",
            exposure: "direct",
            url: "https://example.com/mcp",
            bearer_token_from_env: "MCP_TOKEN",
            default_policy: { mode: "allow", session_grant: "never", audit: false },
          },
        },
      },
      undefined,
    );
    const servers = await resolveMcpServers(parsed, { MCP_TOKEN: "private-test-token" }, () => {
      throw new Error("HTTP credentials do not require account lookup");
    });
    const runtime: ManagedMcpRuntime = new ManagedMcpRuntime({
      cwd: "/work",
      servers,
      selected: () => true,
      getPolicy: () => new PolicyEngine({}, runtime.resolveSubject),
      getAuditor: () => undefined,
    });
    let options!: ManagedMcpOptions;
    runtime.extension((value) => {
      options = value;
      return () => {};
    });
    const transport = options.createTransport({ name: "docs" }) as StreamableHttpTransport;
    expect(transport.options.headers).toEqual({ Authorization: "Bearer private-test-token" });
    expect(runtime.diagnostics()).not.toContain("private-test-token");
  });
  it("permits bounded cancellation and DELETE after invocation abort but rejects another tool call", async () => {
    const { runtime, connection } = setup();
    let options!: ManagedMcpOptions;
    runtime.extension((value) => {
      options = value;
      return () => {};
    });
    const transport = options.createTransport({ name: "docs" }) as StreamableHttpTransport;
    const request = transport.options.fetch!;
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(new Response(null, { status: 202 })),
    );
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    try {
      const execute = vi.fn<ToolDefinition["execute"]>(async () => {
        controller.abort();
        await request("https://example.com/mcp", {
          method: "POST",
          body: JSON.stringify({ method: "notifications/cancelled" }),
        });
        await expect(
          request("https://example.com/mcp", {
            method: "POST",
            body: JSON.stringify({ method: "tools/call" }),
          }),
        ).rejects.toThrow("invalidated");
        await request("https://example.com/mcp", { method: "DELETE" });
        return result;
      });
      const [tool] = runtime.adaptTools("docs", [item("search", execute)], connection);
      await expect(invoke(tool!, "hello", undefined, controller.signal)).rejects.toMatchObject({
        code: "cancelled",
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[0]![1]).toMatchObject({ method: "POST", redirect: "error" });
      expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(false);
      expect(fetch.mock.calls[1]![1]).toMatchObject({ method: "DELETE", redirect: "error" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
