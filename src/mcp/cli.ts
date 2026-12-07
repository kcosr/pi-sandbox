import * as pi from "@earendil-works/pi-coding-agent";
import type { McpServerEntry, McpTransportFactory } from "@earendil-works/pi-coding-agent";
import type { SandboxConfig } from "../domain/index.js";
import type { ManagedMcpCommand } from "../runtime/config-arguments.js";
import { createManagedMcpOAuth } from "./oauth.js";
import { resolveMcpServers } from "./resolve.js";
import { createManagedMcpHttpTransport } from "./runtime.js";

export type ManagedMcpOAuthCommand = (
  action: ManagedMcpCommand["action"],
  entry: McpServerEntry,
  options: {
    createTransport: McpTransportFactory;
    oauth: ReturnType<typeof createManagedMcpOAuth>;
  },
) => Promise<number>;

export async function runMcpCommand(
  { action, id }: ManagedMcpCommand,
  config: SandboxConfig["mcp"],
  environment: NodeJS.ProcessEnv,
): Promise<number> {
  const server = config.servers[id];
  if (!server?.enabled || server.transport !== "http" || server.oauth === undefined)
    throw new Error("MCP OAuth server unavailable");

  const [resolved] =
    action === "login"
      ? await resolveMcpServers({ servers: { [id]: server } }, environment, () => {
          throw new Error("Unexpected account lookup for HTTP MCP");
        })
      : [];
  if (action === "login" && resolved?.status !== "ready")
    throw new Error("MCP OAuth server unavailable");
  const headers = { ...resolved?.headers };

  // The packaged binary uses the patched export. The release declaration check
  // verifies this embedding seam against the exact pinned Pi build.
  const { runManagedMcpOAuthCommand } = pi as typeof pi & {
    runManagedMcpOAuthCommand: ManagedMcpOAuthCommand;
  };
  try {
    return await runManagedMcpOAuthCommand(
      action,
      {
        name: id,
        source: "managed-policy",
        scope: "global",
        config: { url: server.url, headers, oauth: server.oauth },
      },
      {
        createTransport: (_entry, _cwd, provider) =>
          createManagedMcpHttpTransport(server.url, headers, provider),
        oauth: createManagedMcpOAuth(server.url),
      },
    );
  } catch {
    throw new Error(`MCP ${action} failed for "${id}"`);
  }
}
