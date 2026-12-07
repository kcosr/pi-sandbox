import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createManagedMcpOAuth } from "./oauth.js";

describe("managed MCP OAuth network path", () => {
  it("rejects unsafe endpoints and browser URLs", async () => {
    const oauth = createManagedMcpOAuth("https://mcp.example.invalid/mcp");
    for (const url of [
      "http://external.invalid/authorize",
      "http://localhost/authorize",
      "http://127.0.0.1/token",
      "http://[::1]/.well-known/oauth-authorization-server",
      "file:///etc/passwd",
      "https://user:pass@example.invalid/authorize",
      "https://example.invalid/authorize#fragment",
    ]) {
      expect(() => oauth.validateUrl(new URL(url))).toThrow("Invalid MCP OAuth endpoint");
      await expect(oauth.fetch(url)).rejects.toThrow("Invalid MCP OAuth endpoint");
    }
  });

  it("preserves the literal resource query and bounds responses without following redirects", async () => {
    const received: string[] = [];
    const compressed = gzipSync("OAuth metadata");
    const server = createServer((request, response) => {
      received.push(request.url!);
      if (request.url === "/redirect") response.writeHead(302, { location: "/never" }).end();
      else if (request.url === "/large") response.end("x".repeat(256 * 1024 + 1));
      else if (request.url === "/empty") response.writeHead(204).end();
      else if (request.url === "/compressed")
        response
          .writeHead(200, { "content-encoding": "gzip", "content-length": compressed.length })
          .end(compressed);
      else response.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address()!;
    if (typeof address === "string") throw new Error("Expected a TCP address");
    const root = `http://127.0.0.1:${address.port}`;
    const oauth = createManagedMcpOAuth(root + "/mcp");
    try {
      const uri = "/.well-known/oauth-protected-resource/mcp?tenant=x%2fy&tag=x+z&tag=one";
      expect(await (await oauth.fetch(root + uri)).text()).toBe("ok");
      await expect(oauth.fetch(root + "/redirect")).rejects.toThrow();
      await expect(oauth.fetch(root + "/large")).rejects.toThrow("exceeds the size limit");
      const decoded = await oauth.fetch(root + "/compressed");
      expect(decoded.headers.has("content-encoding")).toBe(false);
      expect(decoded.headers.has("content-length")).toBe(false);
      expect(await decoded.text()).toBe("OAuth metadata");
      const empty = await oauth.fetch(root + "/empty");
      expect(empty.status).toBe(204);
      expect(empty.body).toBeNull();
      expect(received).toEqual([uri, "/redirect", "/large", "/compressed", "/empty"]);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });
});
