import { describe, expect, it } from "vitest";
import { parseMcpConfig } from "../config/mcp.js";
import { runMcpCommand } from "./cli.js";

const common = {
  enabled: true,
  exposure: "direct",
  default_policy: { mode: "allow", session_grant: "never", audit: false },
};
const http = { ...common, transport: "http", url: "https://example.invalid/mcp" };
const config = parseMcpConfig(
  {
    servers: {
      disabled: { ...http, enabled: false, oauth: { client_id: "managed" } },
      plain: http,
      stdio: { ...common, transport: "stdio", command: "/fixture/server" },
    },
  },
  undefined,
);

describe("managed MCP CLI admission", () => {
  it.each(["login", "logout"] as const)("rejects unavailable servers for %s", async (action) => {
    for (const id of ["unknown", "disabled", "plain", "stdio"]) {
      await expect(runMcpCommand({ action, id }, config, {})).rejects.toThrow(
        "MCP OAuth server unavailable",
      );
    }
  });
});
