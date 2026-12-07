import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { clearTimeout, setTimeout } from "node:timers";
import { URL, URLSearchParams } from "node:url";
import { parse, stringify } from "@iarna/toml";

/** Exercise the actual managed command, public-client PKCE and the selected user-state store. */
export async function testManagedMcpOAuthCli({ launch, configPath, workspace }) {
  const original = await readFile(configPath, "utf8");
  const agentDir = join(workspace, "oauth-state");
  const query = "?tenant=a%2fb&tag=a+b&tag=two";
  const protectedPath = `/.well-known/oauth-protected-resource/mcp${query}`;
  let origin;
  let challenge;
  let requests = 0;
  let tokenRequests = 0;
  let serverFailure;
  const server = createServer(async (request, response) => {
    try {
      requests++;
      const url = new URL(request.url, origin);
      const json = (payload, headers = {}) =>
        response
          .writeHead(200, { "content-type": "application/json", ...headers })
          .end(JSON.stringify(payload));
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
        assert.equal(request.url, protectedPath);
        return json({
          resource: `${origin}/mcp${query}`,
          authorization_servers: [origin],
          scopes_supported: ["broker"],
        });
      }
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
          authorization_response_iss_parameter_supported: true,
        });
      if (url.pathname === "/authorize") {
        assert.equal(url.searchParams.get("client_id"), "sandbox");
        assert.equal(url.searchParams.get("resource"), `${origin}/mcp${query}`);
        assert.equal(url.searchParams.get("scope"), "broker");
        challenge = url.searchParams.get("code_challenge");
        const redirect = new URL(url.searchParams.get("redirect_uri"));
        assert.equal(redirect.hostname, "127.0.0.1");
        redirect.searchParams.set("code", "test-code");
        redirect.searchParams.set("state", url.searchParams.get("state"));
        redirect.searchParams.set("iss", origin);
        return response.writeHead(302, { location: redirect.href }).end();
      }
      if (request.method === "GET") return response.writeHead(405).end();
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString("utf8");
      if (url.pathname === "/token") {
        tokenRequests++;
        const fields = new URLSearchParams(body);
        assert.equal(fields.get("client_id"), "sandbox");
        assert.equal(fields.get("code"), "test-code");
        assert.equal(fields.get("resource"), `${origin}/mcp${query}`);
        assert.equal(
          createHash("sha256").update(fields.get("code_verifier")).digest("base64url"),
          challenge,
        );
        return json({
          access_token: "fixture-access",
          refresh_token: "fixture-refresh",
          token_type: "Bearer",
        });
      }
      assert.equal(request.url, `/mcp${query}`);
      if (request.headers.authorization !== "Bearer fixture-access")
        return response
          .writeHead(401, {
            "www-authenticate": `Bearer resource_metadata="${origin}${protectedPath}"`,
          })
          .end();
      if (request.method === "DELETE") return response.writeHead(202).end();
      const message = JSON.parse(body);
      if (message.id === undefined) return response.writeHead(202).end();
      const result =
        message.method === "initialize"
          ? {
              protocolVersion: "2025-11-25",
              serverInfo: { name: "offline-broker", version: "1" },
              capabilities: { tools: {} },
            }
          : { tools: [] };
      return json(
        { jsonrpc: "2.0", id: message.id, result },
        { "mcp-session-id": "authorized-session" },
      );
    } catch (error) {
      serverFailure = error;
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(agentDir, "mcp.json"),
      JSON.stringify({
        mcpServers: { broker: { url: `${origin}/untrusted-server` } },
      }),
    );
    const config = parse(original);
    const broker = {
      transport: "http",
      enabled: true,
      exposure: "direct",
      url: `${origin}/mcp${query}`,
      oauth: { client_id: "sandbox" },
      default_policy: { mode: "allow", session_grant: "never", audit: false },
    };
    const plain = { ...broker };
    delete plain.oauth;
    config.mcp.servers = { broker, disabled: { ...broker, enabled: false }, plain };
    await writeFile(configPath, stringify(config));
    const command = (verb, id) => launch(["--agent-dir", agentDir, "mcp", verb, id]);
    const rejected = ["unknown", "disabled", "plain"].map((id) =>
      waitForCommand(command("login", id)),
    );
    for (const result of await Promise.all(rejected)) assert.equal(result.code, 1);
    assert.equal(requests, 0);
    const login = await waitForCommand(command("login", "broker"), async (line) => {
      if (line.startsWith(`${origin}/authorize?`))
        assert.equal((await globalThis.fetch(line)).status, 200);
    });
    if (serverFailure) throw serverFailure;
    assert.equal(login.code, 0, login.output);
    assert.match(login.output, /Signed in to MCP server "broker"/u);
    assert.equal(tokenRequests, 1);
    const statePath = join(agentDir, "mcp-auth.json");
    const states = JSON.parse(await readFile(statePath, "utf8"));
    assert.equal(states[`mcp__broker|${origin}/mcp${query}`].tokens.access_token, "fixture-access");
    const beforeLogout = requests;
    const logout = await waitForCommand(command("logout", "broker"));
    assert.equal(logout.code, 0, logout.output);
    assert.match(logout.output, /Signed out of MCP server "broker"/u);
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), {});
    assert.equal(requests, beforeLogout);
    console.log("Packaged managed MCP OAuth login and logout passed");
  } finally {
    await writeFile(configPath, original);
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
}

async function waitForCommand(child, browser = async () => {}) {
  let output = "";
  let action = Promise.resolve();
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    output += `${line}\n`;
    action = action
      .then(() => browser(line))
      .catch((error) => {
        output += String(error);
        child.kill();
      });
  });
  child.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  const timer = setTimeout(() => child.kill(), 15_000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    await action;
    return { code, output };
  } finally {
    clearTimeout(timer);
    lines.close();
  }
}
