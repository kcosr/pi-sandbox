import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import {
  createMcpExtension,
  type ExtensionFactory,
  type McpServerConfig,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { Compile } from "typebox/compile";
import {
  type AuthProvider,
  StdioTransport,
  StreamableHttpTransport,
  type McpTransport,
  type Tool as McpTool,
} from "@earendil-works/pi-mcp";
import type { ToolPolicy } from "../domain/index.js";
import {
  prepareApprovalRequest,
  type JsonObject,
  type PolicyEngine,
  type ResolvedSubjectPolicy,
} from "../permissions/index.js";
import type { ToolAuditor } from "../audit/tools.js";
import { approvalPreview, approvalUi } from "../permissions/index.js";
import { assertCurrentManagedChild, currentManagedChild } from "../subagents/invocation.js";
import { ManagedToolExecutionError } from "../runtime/tool-error.js";
import type { ResolvedMcpServer } from "./resolve.js";
import { mcpSubject, resolveMcpPolicy } from "./policy.js";
import type { ManagedMcpPreferences, McpPreferencePatch, McpPresentation } from "./preferences.js";
import { createManagedMcpOAuth } from "./oauth.js";

const MESSAGE_LIMIT = 16 * 1024 * 1024;
interface ServerEntry {
  name: string;
  config: McpServerConfig;
  source: string;
  scope: "global";
}
export interface McpConnection {
  readonly state: string;
  getClient(): Promise<unknown>;
  prepareOAuth(): Promise<void>;
  close(): Promise<void>;
}
export interface McpCatalogItem {
  readonly tool: McpTool;
  readonly definition: ToolDefinition;
}
export interface ManagedMcpOptions {
  readonly loadConfig: () => {
    servers: ServerEntry[];
    autoEnableCodemode: boolean;
    errors: string[];
  };
  readonly createTransport: (
    entry: { name: string },
    cwd?: string,
    authProvider?: AuthProvider,
  ) => McpTransport;
  readonly toolsOnly: true;
  readonly authentication: false;
  readonly managedOAuth: typeof createManagedMcpOAuth;
  readonly management: {
    readonly exposures: readonly McpPresentation[];
    readonly persistenceLabel: string;
    readonly updateConfig: (
      entry: { name: string },
      patch: Pick<McpServerConfig, "enabled" | "exposure">,
    ) => Promise<void>;
  };
  readonly serverLogging: false;
  readonly allowRegisteredServers: false;
  readonly resultMode: "inline";
  readonly startupWaitMs: number;
  readonly adaptTools: (
    entry: { name: string },
    catalog: readonly McpCatalogItem[],
    connection: McpConnection,
  ) => readonly ToolDefinition[];
  readonly onServerState: (entry: { name: string }, connection: McpConnection) => void;
}
export type ManagedMcpFactory = (options: ManagedMcpOptions) => ExtensionFactory;
interface Admission {
  readonly server: string;
  readonly rawName: string;
  readonly subject: string;
  readonly revision: string;
  readonly hash: string;
  readonly policy: ToolPolicy;
  readonly rule: string;
  /** Exposure before policy hides disabled tools from the registry. */
  readonly exposure: NonNullable<ToolDefinition["exposure"]>;
  readonly definition: ToolDefinition;
  readonly connection: McpConnection;
  live: boolean;
}
interface InvocationGuard {
  readonly current: () => boolean;
  readonly signal: AbortSignal;
}
export function createManagedMcpHttpTransport(
  url: string,
  headers: Readonly<Record<string, string>>,
  authProvider: AuthProvider | undefined,
  getInvocation?: () => InvocationGuard | undefined,
): StreamableHttpTransport {
  const managedAuthProvider: AuthProvider | undefined =
    authProvider === undefined
      ? undefined
      : {
          token: () => authProvider.token(),
          ...(authProvider.onUnauthorized === undefined
            ? {}
            : {
                onUnauthorized: async (context) => {
                  await authProvider.onUnauthorized!(context);
                  if (context.response.status !== 401)
                    throw new Error("MCP OAuth retry requires HTTP 401");
                },
              }),
        };
  return new StreamableHttpTransport({
    url,
    headers: { ...headers },
    maxMessageBytes: MESSAGE_LIMIT,
    ...(managedAuthProvider === undefined ? {} : { authProvider: managedAuthProvider }),
    fetch: async (url, init) => {
      const method: unknown =
        init?.method === "POST" && typeof init.body === "string"
          ? (JSON.parse(init.body) as { method?: unknown }).method
          : undefined;
      let signal = init?.signal;
      if (method === "tools/call") {
        const invocation = getInvocation?.();
        if (invocation === undefined || !invocation.current() || invocation.signal.aborted)
          throw new Error("MCP dispatch invalidated");
        signal = signal == null ? invocation.signal : AbortSignal.any([signal, invocation.signal]);
      } else if (method === "notifications/cancelled") {
        // Cancellation is protocol cleanup and may run after the invocation aborted.
        const deadline = AbortSignal.timeout(1000);
        signal = signal == null ? deadline : AbortSignal.any([signal, deadline]);
      }
      return fetch(url, {
        ...init,
        redirect: "error",
        ...(signal === undefined ? {} : { signal }),
      });
    },
  });
}
interface ServerState {
  readonly resolved: ResolvedMcpServer;
  status: string;
  enabled: boolean;
  exposure: McpPresentation;
  generation: number;
  active: number;
  connection?: McpConnection;
  transport?: McpTransport;
}

function baseExposure(
  definition: ToolDefinition,
  server: McpPresentation,
  codemodeAvailable: boolean,
): NonNullable<ToolDefinition["exposure"]> {
  if (server === "hidden" || definition.exposure === "hidden") return "hidden";
  if (definition.exposure === "codemode") return codemodeAvailable ? "codemode" : "hidden";
  if (server === "codemode" || definition.exposure === "deferred")
    return codemodeAvailable ? "deferred" : "hidden";
  return "direct";
}

function usesOAuth(policy: ResolvedMcpServer["policy"]): boolean {
  return policy.transport === "http" && policy.oauth !== undefined;
}
function validText(value: unknown, maximum: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Buffer.byteLength(value) <= maximum &&
    !/[\p{Cc}\uD800-\uDFFF]/u.test(value)
  );
}
function freezeJson<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeJson(child);
    Object.freeze(value);
  }
  return value;
}
function checkedSchema(schema: Record<string, unknown>): TSchema {
  let nodes = 0;
  function visit(value: unknown, depth: number): void {
    if (++nodes > 100000 || depth > 64) throw new Error("MCP schema exceeds limits");
    if (value !== null && typeof value === "object")
      for (const child of Object.values(value)) visit(child, depth + 1);
  }
  visit(schema, 0);
  if (schema.type !== undefined && schema.type !== "object")
    throw new Error("MCP input schema must be an object");
  return freezeJson(structuredClone({ ...schema, type: "object" }));
}

/** One logical session's admitted dynamic catalog. All authority comes from typed entries. */
export class ManagedMcpRuntime {
  private readonly servers = new Map<string, ServerState>();
  private readonly admissions = new Map<string, Admission>();
  private readonly owners = new Map<string, string>();
  private readonly guard = new AsyncLocalStorage<InvocationGuard>();
  private readonly controller = new AbortController();
  private readonly pending = new Set<Promise<unknown>>();
  private active = 0;
  private sequence = 0;
  private stopped = false;

  public constructor(
    private readonly options: {
      readonly cwd: string;
      readonly servers: readonly ResolvedMcpServer[];
      readonly selected: (name: string) => boolean;
      readonly autoEnableCodemode?: boolean;
      readonly preferences?: ManagedMcpPreferences;
      readonly getPolicy: () => PolicyEngine | undefined;
      readonly getAuditor: () => ToolAuditor | undefined;
      readonly beforeApproval?: () => void;
      readonly transportFactory?: (
        server: ResolvedMcpServer,
        authProvider?: AuthProvider,
      ) => McpTransport;
    },
  ) {
    for (const resolved of options.servers) {
      const preference = options.preferences?.server(resolved.policy.id);
      this.servers.set(resolved.policy.id, {
        resolved,
        status: resolved.status,
        enabled: preference?.enabled !== false,
        exposure:
          preference?.exposure === "codemode" && !options.autoEnableCodemode
            ? resolved.policy.exposure
            : (preference?.exposure ?? resolved.policy.exposure),
        generation: 0,
        active: 0,
      });
    }
  }

  public resolveSubject = (subject: string): ResolvedSubjectPolicy | undefined => {
    const admission = this.admissions.get(subject);
    return admission !== undefined && this.current(admission)
      ? { policy: admission.policy, revision: admission.revision }
      : undefined;
  };

  public extension(factory: ManagedMcpFactory = createMcpExtension): ExtensionFactory {
    return factory({
      toolsOnly: true,
      authentication: false,
      managedOAuth: createManagedMcpOAuth,
      management: {
        exposures: this.options.autoEnableCodemode
          ? ["direct", "codemode", "hidden"]
          : ["direct", "hidden"],
        persistenceLabel: "saved for this user",
        updateConfig: (entry, patch) => this.updatePresentation(entry.name, patch),
      },
      serverLogging: false,
      allowRegisteredServers: false,
      resultMode: "inline",
      startupWaitMs: 10000,
      loadConfig: () => ({
        servers: [...this.servers.values()]
          .filter((server) => server.resolved.status === "ready")
          .map(({ resolved, enabled, exposure }) => {
            const policy = resolved.policy;
            return {
              name: policy.id,
              source: "managed-policy",
              scope: "global" as const,
              config: {
                enabled,
                exposure,
                timeout: policy.timeoutMs / 1000,
                ...(policy.transport === "http"
                  ? {
                      url: resolved.url!,
                      headers: resolved.headers!,
                      ...(policy.oauth === undefined ? {} : { oauth: policy.oauth }),
                    }
                  : {
                      command: policy.command,
                      args: [...policy.args],
                      env: resolved.environment!,
                    }),
              },
            };
          }),
        autoEnableCodemode:
          this.options.autoEnableCodemode === true &&
          this.options.preferences?.autoEnableCodemode !== false,
        errors: [],
      }),
      createTransport: (entry, _cwd, authProvider) =>
        this.createTransport(entry.name, authProvider),
      adaptTools: (entry, catalog, connection) => this.adaptTools(entry.name, catalog, connection),
      onServerState: (entry, connection) => this.serverChanged(entry.name, connection),
    });
  }

  private async updatePresentation(
    id: string,
    patch: Pick<McpServerConfig, "enabled" | "exposure">,
  ): Promise<void> {
    const state = this.servers.get(id);
    const exposure = patch.exposure;
    if (
      this.stopped ||
      state?.resolved.status !== "ready" ||
      Object.keys(patch).some((key) => key !== "enabled" && key !== "exposure") ||
      (patch.enabled !== undefined && typeof patch.enabled !== "boolean") ||
      (exposure !== undefined &&
        exposure !== "direct" &&
        exposure !== "hidden" &&
        (exposure !== "codemode" || !this.options.autoEnableCodemode))
    )
      throw new Error("MCP presentation change unavailable");
    const preference: McpPreferencePatch = {
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(exposure !== undefined ? { exposure } : {}),
    };
    await this.options.preferences?.update(id, preference);
    if (this.stopped) throw new Error("MCP session ended");
    this.invalidate(id);
    if (patch.enabled !== undefined) state.enabled = patch.enabled;
    if (exposure !== undefined) state.exposure = exposure;
  }

  private invalidate(server: string): void {
    const state = this.servers.get(server);
    if (state !== undefined) state.generation++;
    for (const admission of this.admissions.values())
      if (admission.server === server) {
        admission.live = false;
        this.options.getPolicy()?.invalidateSubject(admission.subject);
      }
  }

  public serverChanged(server: string, connection: McpConnection): void {
    const state = this.servers.get(server);
    if (state === undefined || this.stopped) return;
    if (state.connection !== undefined && state.connection !== connection) this.invalidate(server);
    state.connection = connection;
    state.status =
      (connection.state === "needs-auth" && usesOAuth(state.resolved.policy)) ||
      ["connecting", "connected", "disconnected", "failed", "closed"].includes(connection.state)
        ? connection.state
        : "unavailable";
    if (connection.state !== "connected") this.invalidate(server);
  }

  public adaptTools(
    server: string,
    catalog: readonly McpCatalogItem[],
    connection: McpConnection,
  ): readonly ToolDefinition[] {
    if (this.stopped && catalog.length === 0) return [];
    const state = this.servers.get(server);
    if (state === undefined || state.resolved.status !== "ready" || this.stopped)
      throw new Error("MCP server unavailable");
    if (
      catalog.length > 1024 ||
      Buffer.byteLength(JSON.stringify(catalog.map((item) => item.tool))) > 8 * 1024 * 1024
    ) {
      this.invalidate(server);
      state.status = "invalid-catalog";
      throw new Error("MCP catalog exceeds limits");
    }
    const next = new Map<string, Admission>();
    const names = new Set<string>();
    try {
      for (const item of catalog) {
        const raw = item.tool.name;
        const name = item.definition.name;
        if (
          !validText(raw, 128) ||
          !/^mcp__[A-Za-z0-9_]+$/.test(name) ||
          name.length > 64 ||
          names.has(name)
        )
          throw new Error("Invalid MCP tool identity");
        names.add(name);
        const subject = mcpSubject(server, raw);
        if (next.has(subject) || (this.owners.has(name) && this.owners.get(name) !== subject))
          throw new Error("Ambiguous MCP tool identity");
        if (
          item.tool.inputSchema === null ||
          typeof item.tool.inputSchema !== "object" ||
          Array.isArray(item.tool.inputSchema)
        )
          throw new Error("Invalid MCP schema");
        const parameters = checkedSchema(item.tool.inputSchema);
        const validator = Compile(parameters);
        const { policy, rule } = resolveMcpPolicy(state.resolved.policy, raw);
        // Pi demotes schemas that cannot be sent in a model's tool declarations.
        // A direct server must never promote such a tool back to direct.
        const exposure = baseExposure(
          item.definition,
          state.exposure,
          this.options.autoEnableCodemode === true,
        );
        const hash = createHash("sha256")
          .update(JSON.stringify([state.generation, item.tool, name, exposure]))
          .digest("hex");
        const old = this.admissions.get(subject);
        const revision = old?.live && old.hash === hash ? old.revision : String(++this.sequence);
        const base = { ...item.definition, parameters };
        const admission: Admission = {
          server,
          rawName: raw,
          subject,
          revision,
          hash,
          policy,
          rule,
          exposure,
          definition: base,
          connection,
          live: true,
        };
        const wrapped: ToolDefinition = {
          ...base,
          exposure:
            policy.mode === "disabled" || !state.enabled || !this.options.selected(name)
              ? "hidden"
              : exposure,
          execute: (id, params, signal, update, ctx) => {
            const work = this.invoke(
              admission,
              validator.Check.bind(validator),
              id,
              params,
              signal,
              update,
              ctx,
            );
            this.pending.add(work);
            void work.finally(() => this.pending.delete(work)).catch(() => undefined);
            return work;
          },
        };
        const auditor = this.options.getAuditor();
        const definition =
          policy.audit && auditor !== undefined
            ? auditor.wrap(wrapped, "host", undefined, undefined, {
                mcp_server: server,
                mcp_tool: raw,
                mcp_transport: state.resolved.policy.transport,
              })
            : wrapped;
        next.set(subject, { ...admission, definition });
      }
    } catch {
      this.invalidate(server);
      state.status = "invalid-catalog";
      throw new Error("Invalid MCP catalog");
    }
    const hidden: ToolDefinition[] = [];
    for (const old of this.admissions.values())
      if (old.server === server) {
        const replacement = next.get(old.subject);
        if (replacement?.revision !== old.revision)
          this.options.getPolicy()?.invalidateSubject(old.subject);
        if (replacement === undefined) {
          old.live = false;
          hidden.push({
            ...old.definition,
            exposure: "hidden",
            execute: () => Promise.reject(new Error("MCP tool withdrawn")),
          });
        }
      }
    for (const [subject, admission] of next) {
      this.admissions.set(subject, admission);
      this.owners.set(admission.definition.name, subject);
    }
    state.connection = connection;
    return [...next.values()].map((admission) => admission.definition).concat(hidden);
  }

  private current(admission: Admission): boolean {
    const latest = this.admissions.get(admission.subject);
    return (
      !this.stopped &&
      this.servers.get(admission.server)?.enabled === true &&
      this.servers.get(admission.server)?.exposure !== "hidden" &&
      latest?.live === true &&
      latest.exposure !== "hidden" &&
      latest.revision === admission.revision &&
      admission.connection.state === "connected" &&
      this.options.selected(admission.definition.name)
    );
  }

  private async invoke(
    admission: Admission,
    check: (args: unknown) => boolean,
    ...[id, params, signal, update, ctx]: Parameters<ToolDefinition["execute"]>
  ): ReturnType<ToolDefinition["execute"]> {
    if (!this.current(admission))
      throw new Error("MCP tool changed or unavailable; make a fresh call");
    const state = this.servers.get(admission.server)!;
    const operationSignal =
      signal === undefined
        ? this.controller.signal
        : AbortSignal.any([signal, this.controller.signal]);
    if (usesOAuth(state.resolved.policy)) {
      if (state.active === 0 && !operationSignal.aborted) {
        let onAbort!: () => void;
        const cancelled = new Promise<void>((resolve) => {
          onAbort = () => resolve();
          operationSignal.addEventListener("abort", onAbort, { once: true });
        });
        try {
          // A cancelled caller can leave while the shared refresh saves a rotated token.
          await Promise.race([cancelled, admission.connection.prepareOAuth()]);
        } catch {
          if (!operationSignal.aborted) throw new Error("MCP server unavailable");
        } finally {
          operationSignal.removeEventListener("abort", onAbort);
        }
      }
      if (!this.current(admission) || operationSignal.aborted)
        throw new Error("MCP invocation changed or cancelled; make a fresh call");
    }
    const policy = this.options.getPolicy();
    if (policy === undefined) throw new Error("MCP policy unavailable");
    if (Buffer.byteLength(JSON.stringify(params)) > MESSAGE_LIMIT)
      throw new Error("MCP arguments exceed limits");
    const request = prepareApprovalRequest({
      subject: admission.subject,
      display: approvalPreview(`${admission.server}/${admission.rawName}`, params as JsonObject),
      arguments: params as JsonObject,
    });
    if (!check(request.arguments)) throw new Error("Invalid MCP tool arguments");
    const ui = approvalUi(ctx, undefined, this.options.beforeApproval);
    assertCurrentManagedChild();
    currentManagedChild()?.setActivity("checking approval");
    const decision = await policy.evaluate(request, {
      signal: operationSignal,
      ...(ui === undefined ? {} : { ui }),
    });
    await this.options.getAuditor()?.decision(decision, admission.definition.name);
    assertCurrentManagedChild();
    currentManagedChild()?.setActivity("running tools");
    if (!decision.allowed) throw new Error(`MCP tool denied: ${decision.reason}`);
    if (!this.current(admission) || operationSignal.aborted)
      throw new Error("MCP invocation changed or cancelled; make a fresh call");
    const server = this.servers.get(admission.server)!;
    if (server.active >= 16 || this.active >= 64) throw new Error("MCP server busy");
    server.active++;
    this.active++;
    const deadline = new AbortController();
    const timeout = setTimeout(() => deadline.abort(), server.resolved.policy.timeoutMs);
    const dispatchSignal = AbortSignal.any([operationSignal, deadline.signal]);
    try {
      const result = await this.guard.run(
        { current: () => this.current(admission), signal: dispatchSignal },
        () => admission.definition.execute(id, request.arguments, dispatchSignal, update, ctx),
      );
      if (dispatchSignal.aborted) throw new Error("MCP invocation cancelled or timed out");
      if (Buffer.byteLength(JSON.stringify(result)) > MESSAGE_LIMIT * 2)
        throw new Error("MCP result exceeds limits");
      return result;
    } catch {
      if (dispatchSignal.aborted && server.resolved.policy.transport === "stdio")
        await server.transport?.close();
      throw new ManagedToolExecutionError(
        deadline.signal.aborted ? "timeout" : operationSignal.aborted ? "cancelled" : "error",
        server.status === "needs-auth" && !dispatchSignal.aborted
          ? "MCP sign-in required. Run /mcp to sign in."
          : undefined,
      );
    } finally {
      clearTimeout(timeout);
      server.active--;
      this.active--;
    }
  }

  private createTransport(id: string, authProvider?: AuthProvider): McpTransport {
    const state = this.servers.get(id);
    if (state === undefined || this.stopped || !state.enabled || state.resolved.status !== "ready")
      throw new Error("MCP server unavailable");
    const { resolved } = state;
    const policy = resolved.policy;
    const provider = usesOAuth(policy) ? authProvider : undefined;
    const transport: McpTransport =
      this.options.transportFactory?.(resolved, provider) ??
      (policy.transport === "http"
        ? createManagedMcpHttpTransport(resolved.url!, resolved.headers!, provider, () =>
            this.guard.getStore(),
          )
        : new StdioTransport({
            command: policy.command,
            args: policy.args,
            cwd: this.options.cwd,
            env: { ...resolved.environment },
            inheritEnv: false,
            stderr: "pipe",
            maxMessageBytes: MESSAGE_LIMIT,
            maxStderrBytes: 64 * 1024,
          }));
    transport.onClose(() => {
      if (state.transport === transport) {
        state.status = "disconnected";
        this.invalidate(id);
      }
    });
    const send = transport.send.bind(transport);
    transport.send = async (message, options) => {
      if (Buffer.byteLength(JSON.stringify(message)) > MESSAGE_LIMIT) {
        await transport.close();
        throw new Error("MCP message exceeds limits");
      }
      if ("method" in message && message.method === "tools/call") {
        const invocation = this.guard.getStore();
        if (invocation === undefined || !invocation.current() || invocation.signal.aborted)
          throw new Error("MCP dispatch not authorized");
      }
      return send(message, options);
    };
    state.transport = transport;
    return transport;
  }

  public diagnostics(serverId?: string): string {
    const lines = ["MCP servers (host execution)"];
    for (const [id, state] of this.servers) {
      if (serverId !== undefined && id !== serverId) continue;
      const status =
        state.resolved.status === "disabled"
          ? "disabled by administrator"
          : state.enabled
            ? state.status
            : "disabled by user";
      lines.push(`${id}: ${state.resolved.policy.transport}, ${state.exposure}, ${status}`);
      if (serverId !== undefined)
        for (const tool of this.admissions.values())
          if (tool.server === id && tool.live) {
            lines.push(
              `  ${tool.rawName}: ${tool.policy.mode}, rule ${tool.rule}, session grant ${this.options.getPolicy()?.hasSessionGrant(tool.subject) === true ? "active" : "none"}`,
            );
          }
    }
    if (lines.length === 1) lines.push(serverId === undefined ? "none" : "Unknown MCP server");
    return lines.join("\n");
  }

  public async close(): Promise<void> {
    this.stopped = true;
    this.controller.abort();
    for (const id of this.servers.keys()) this.invalidate(id);
    await Promise.allSettled(
      [...this.servers.values()].map((server) => {
        if (usesOAuth(server.resolved.policy) && server.connection !== undefined)
          return server.connection.close();
        return server.transport?.close() ?? Promise.resolve();
      }),
    );
    await Promise.allSettled([...this.pending]);
  }
}
