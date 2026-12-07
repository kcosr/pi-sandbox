import type { McpFetch } from "@earendil-works/pi-mcp";
import { validateMcpUrl } from "../domain/mcp-url.js";

const MAX_OAUTH_RESPONSE_BYTES = 256 * 1024;

function validateOAuthUrl(url: URL): void {
  try {
    validateMcpUrl(url.href);
  } catch {
    throw new TypeError("Invalid MCP OAuth endpoint");
  }
}

/** OAuth metadata and tokens stay on a separate network path from model tool requests. */
const fetchOAuth: McpFetch = async (url, init) => {
  validateOAuthUrl(new URL(url));
  const response = await fetch(url, { ...init, redirect: "error" });
  if (response.body === null) return response;

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const value: unknown = chunk.value;
      if (!(value instanceof Uint8Array)) throw new TypeError("Invalid MCP OAuth response body");
      bytes += value.byteLength;
      if (bytes > MAX_OAUTH_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        // Pi treats network errors during discovery as terminal.
        throw new TypeError("MCP OAuth response exceeds the size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new Response(Buffer.concat(chunks, bytes), {
    status: response.status,
    headers: response.headers,
  });
};

export const managedMcpOAuth = Object.freeze({ fetch: fetchOAuth, validateUrl: validateOAuthUrl });
