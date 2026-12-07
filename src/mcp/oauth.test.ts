import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { managedMcpOAuth } from "./oauth.js";

describe("managed MCP OAuth network path", () => {
  it("rejects unsafe endpoints and browser URLs", async () => {
    for (const url of [
      "http://external.invalid/authorize",
      "file:///etc/passwd",
      "https://user:pass@example.invalid/authorize",
      "https://example.invalid/authorize#fragment",
    ]) {
      expect(() => managedMcpOAuth.validateUrl(new URL(url))).toThrow("Invalid MCP OAuth endpoint");
      await expect(managedMcpOAuth.fetch(url)).rejects.toThrow("Invalid MCP OAuth endpoint");
    }
  });

  it("preserves the literal resource query and bounds responses without following redirects", async () => {
    const received: string[] = [];
    const server = createServer((request, response) => {
      received.push(request.url!);
      if (request.url === "/redirect") response.writeHead(302, { location: "/never" }).end();
      else if (request.url === "/large") response.end("x".repeat(256 * 1024 + 1));
      else response.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address()!;
    if (typeof address === "string") throw new Error("Expected a TCP address");
    const root = `http://127.0.0.1:${address.port}`;
    try {
      const uri = "/.well-known/oauth-protected-resource/mcp?tenant=x%2fy&tag=x+z&tag=one";
      expect(await (await managedMcpOAuth.fetch(root + uri)).text()).toBe("ok");
      await expect(managedMcpOAuth.fetch(root + "/redirect")).rejects.toThrow();
      await expect(managedMcpOAuth.fetch(root + "/large")).rejects.toThrow(
        "exceeds the size limit",
      );
      expect(received).toEqual([uri, "/redirect", "/large"]);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });
});
