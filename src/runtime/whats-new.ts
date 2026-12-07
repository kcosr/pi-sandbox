import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { IS_COMPILED_BUILD, PRODUCT_VERSION } from "../version.js";

const MAX_WHATS_NEW_BYTES = 1024 * 1024;
const MAX_STATE_BYTES = 4096;
const STATE_VERSION = 1;
const VERSION_HEADER = /^##\s+\[?(\d+)\.(\d+)\.(\d+)\]?(?:\s|$)/u;
const VERSION_CORE = /^v?(\d+)\.(\d+)\.(\d+)(?:$|[+-])/u;

export interface VersionCore {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

export interface WhatsNewEntry extends VersionCore {
  readonly content: string;
}

export interface ManagedChangelogProvider {
  readonly getStartupChangelog: () => string | undefined;
  readonly getFullChangelog: () => string | undefined;
}

export interface ManagedChangelogOptions {
  readonly agentDir: string;
  readonly currentVersion?: string;
  readonly whatsNewPath?: string;
}

type BoundedFileResult =
  | { readonly kind: "ok"; readonly content: string }
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" };

function parseSafeVersionParts(
  majorRaw: string,
  minorRaw: string,
  patchRaw: string,
): VersionCore | undefined {
  const major = Number.parseInt(majorRaw, 10);
  const minor = Number.parseInt(minorRaw, 10);
  const patch = Number.parseInt(patchRaw, 10);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return undefined;
  }
  return { major, minor, patch };
}

export function parseVersionCore(version: string): VersionCore | undefined {
  const match = VERSION_CORE.exec(version.trim());
  if (!match) return undefined;
  return parseSafeVersionParts(match[1]!, match[2]!, match[3]!);
}

export function formatVersionCore(version: VersionCore): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

export function compareVersionCore(left: VersionCore, right: VersionCore): number {
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

const FENCE_LINE = /^\s*(`{3,}|~{3,})/u;

export function parseWhatsNew(markdown: string): WhatsNewEntry[] {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const entries: WhatsNewEntry[] = [];
  let currentVersion: VersionCore | undefined;
  let currentLines: string[] = [];
  let activeFence: { readonly char: string; readonly length: number } | undefined;

  for (const line of lines) {
    const fenceMatch = FENCE_LINE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!activeFence) {
        activeFence = { char: marker[0]!, length: marker.length };
      } else if (marker[0] === activeFence.char && marker.length >= activeFence.length) {
        activeFence = undefined;
      }
      if (currentVersion) currentLines.push(line);
      continue;
    }

    if (!activeFence && line.startsWith("## ")) {
      if (currentVersion && currentLines.length > 0) {
        entries.push({ ...currentVersion, content: currentLines.join("\n").trim() });
      }
      const match = VERSION_HEADER.exec(line);
      const parsed = match ? parseSafeVersionParts(match[1]!, match[2]!, match[3]!) : undefined;
      if (parsed) {
        currentVersion = parsed;
        currentLines = [line];
      } else {
        currentVersion = undefined;
        currentLines = [];
      }
    } else if (currentVersion) {
      currentLines.push(line);
    }
  }

  if (currentVersion && currentLines.length > 0) {
    entries.push({ ...currentVersion, content: currentLines.join("\n").trim() });
  }
  return entries;
}

export function resolveWhatsNewPath(options?: {
  readonly compiled?: boolean;
  readonly execPath?: string;
  readonly moduleUrl?: string;
}): string {
  const compiled = options?.compiled ?? IS_COMPILED_BUILD;
  if (compiled) {
    const executable = options?.execPath ?? process.execPath;
    return join(dirname(realpathSync(executable)), "WHATS_NEW.md");
  }
  return fileURLToPath(new URL("../../WHATS_NEW.md", options?.moduleUrl ?? import.meta.url));
}

function readBoundedRegularFile(path: string, maxBytes: number): BoundedFileResult {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stats = fstatSync(fd);
    if (!stats.isFile() || stats.size > maxBytes) return { kind: "invalid" };
    const buffer = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const bytesRead = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > maxBytes) return { kind: "invalid" };
    return { kind: "ok", content: buffer.subarray(0, offset).toString("utf8") };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { kind: "missing" };
    return { kind: "invalid" };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors after reading.
      }
    }
  }
}

function isExistingUserState(agentDir: string): boolean {
  try {
    return lstatSync(join(agentDir, "settings.json")).isFile();
  } catch {
    return false;
  }
}

function parseStateLastSeenVersion(raw: string): VersionCore | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("version" in parsed) ||
      parsed.version !== STATE_VERSION ||
      !("lastSeenVersion" in parsed) ||
      typeof parsed.lastSeenVersion !== "string"
    ) {
      return undefined;
    }
    return parseVersionCore(parsed.lastSeenVersion);
  } catch {
    return undefined;
  }
}

function writeChangelogState(agentDir: string, version: string): void {
  let temporaryPath: string | undefined;
  try {
    const stateDir = join(agentDir, "pi-sandbox");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const dirStats = lstatSync(stateDir);
    if (!dirStats.isDirectory()) return;
    if (realpathSync(stateDir) !== join(realpathSync(agentDir), "pi-sandbox")) return;

    const statePath = join(stateDir, "changelog.json");
    try {
      if (!lstatSync(statePath).isFile()) return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
    }

    const payload = `${JSON.stringify({ version: STATE_VERSION, lastSeenVersion: version }, null, 2)}\n`;
    temporaryPath = join(stateDir, `.changelog-${randomUUID()}.tmp`);
    const fd = openSync(
      temporaryPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      writeFileSync(fd, payload, "utf8");
    } finally {
      closeSync(fd);
    }
    renameSync(temporaryPath, statePath);
    temporaryPath = undefined;
  } catch {
    // Best-effort state persistence must never block interactive startup.
  } finally {
    if (temporaryPath !== undefined) {
      try {
        rmSync(temporaryPath, { force: true });
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}

type ReadEntriesResult =
  { readonly kind: "ok"; readonly entries: WhatsNewEntry[] } | { readonly kind: "unavailable" };

export function createManagedChangelogProvider(
  options: ManagedChangelogOptions,
): ManagedChangelogProvider {
  const readEntries = (): ReadEntriesResult => {
    let path: string;
    try {
      path = options.whatsNewPath ?? resolveWhatsNewPath();
    } catch {
      return { kind: "unavailable" };
    }
    const file = readBoundedRegularFile(path, MAX_WHATS_NEW_BYTES);
    if (file.kind !== "ok") return { kind: "unavailable" };
    return { kind: "ok", entries: parseWhatsNew(file.content) };
  };

  return {
    getStartupChangelog(): string | undefined {
      const current = parseVersionCore(options.currentVersion ?? PRODUCT_VERSION);
      if (!current) return undefined;
      const loaded = readEntries();
      if (loaded.kind !== "ok") return undefined;

      const normalizedCurrent = formatVersionCore(current);
      const eligibleEntries = loaded.entries
        .filter((entry) => compareVersionCore(entry, current) <= 0)
        .sort((left, right) => compareVersionCore(right, left));

      const statePath = join(options.agentDir, "pi-sandbox", "changelog.json");
      const stateFile = readBoundedRegularFile(statePath, MAX_STATE_BYTES);

      if (stateFile.kind === "missing") {
        writeChangelogState(options.agentDir, normalizedCurrent);
        if (isExistingUserState(options.agentDir) && eligibleEntries.length > 0) {
          return eligibleEntries[0]!.content;
        }
        return undefined;
      }

      if (stateFile.kind === "invalid") {
        writeChangelogState(options.agentDir, normalizedCurrent);
        return undefined;
      }

      const lastSeen = parseStateLastSeenVersion(stateFile.content);
      if (!lastSeen) {
        writeChangelogState(options.agentDir, normalizedCurrent);
        return undefined;
      }

      const newEntries = eligibleEntries.filter((entry) => compareVersionCore(entry, lastSeen) > 0);
      if (newEntries.length > 0 || compareVersionCore(current, lastSeen) > 0) {
        writeChangelogState(options.agentDir, normalizedCurrent);
      }
      if (newEntries.length > 0) {
        return newEntries.map((entry) => entry.content).join("\n\n");
      }
      return undefined;
    },

    getFullChangelog(): string | undefined {
      const current = parseVersionCore(options.currentVersion ?? PRODUCT_VERSION);
      if (!current) return undefined;
      const loaded = readEntries();
      if (loaded.kind !== "ok") return undefined;
      const eligibleEntries = loaded.entries
        .filter((entry) => compareVersionCore(entry, current) <= 0)
        .sort(compareVersionCore);
      if (eligibleEntries.length === 0) return undefined;
      return eligibleEntries.map((entry) => entry.content).join("\n\n");
    },
  };
}
