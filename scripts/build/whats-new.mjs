import { lstat, readFile } from "node:fs/promises";

const MAX_WHATS_NEW_BYTES = 1024 * 1024;
const VERSION_HEADER = /^##\s+\[?(\d+)\.(\d+)\.(\d+)\]?(?:\s|$)/u;
const VERSION_CORE = /^v?(\d+)\.(\d+)\.(\d+)(?:$|[+-])/u;
const FENCE_LINE = /^\s*(`{3,}|~{3,})/u;

function parseCore(raw) {
  const match = VERSION_CORE.exec(raw.trim());
  if (!match) return undefined;
  const parts = match.slice(1).map((part) => Number.parseInt(part, 10));
  if (!parts.every(Number.isSafeInteger)) return undefined;
  return `${parts[0]}.${parts[1]}.${parts[2]}`;
}

export function parseWhatsNewVersions(markdown) {
  const versions = [];
  let activeFence;
  for (const line of markdown.replaceAll("\r\n", "\n").split("\n")) {
    const fenceMatch = FENCE_LINE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!activeFence) {
        activeFence = { char: marker[0], length: marker.length };
      } else if (marker[0] === activeFence.char && marker.length >= activeFence.length) {
        activeFence = undefined;
      }
      continue;
    }
    if (activeFence || !line.startsWith("## ")) continue;
    const match = VERSION_HEADER.exec(line);
    if (!match) continue;
    const parts = match.slice(1).map((part) => Number.parseInt(part, 10));
    if (parts.every(Number.isSafeInteger)) versions.push(`${parts[0]}.${parts[1]}.${parts[2]}`);
  }
  return versions;
}

export async function validateWhatsNewFile(path, expectedVersion) {
  const targetVersion = parseCore(expectedVersion);
  if (targetVersion === undefined) {
    throw new Error(`invalid expected What's New version: ${expectedVersion}`);
  }
  const stats = await lstat(path).catch(() => undefined);
  if (stats?.isFile() !== true) {
    throw new Error(`What's New file is missing or not a regular file: ${path}`);
  }
  if (stats.size > MAX_WHATS_NEW_BYTES) {
    throw new Error(`What's New file exceeds ${MAX_WHATS_NEW_BYTES} bytes: ${path}`);
  }
  const content = await readFile(path, "utf8");
  const versions = parseWhatsNewVersions(content);
  if (!versions.includes(targetVersion)) {
    throw new Error(`What's New file ${path} is missing a ## ${targetVersion} section`);
  }
  return versions;
}
