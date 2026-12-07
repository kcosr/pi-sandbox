import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { PRODUCT_VERSION } from "../version.js";
import {
  compareVersionCore,
  createManagedChangelogProvider,
  formatVersionCore,
  parseVersionCore,
  parseWhatsNew,
  resolveWhatsNewPath,
} from "./whats-new.js";

async function loadBuildWhatsNewVersions(): Promise<(markdown: string) => string[]> {
  const modulePath = new URL("../../scripts/build/whats-new.mjs", import.meta.url).href;
  const loaded = (await import(modulePath)) as {
    readonly parseWhatsNewVersions: (markdown: string) => string[];
  };
  return loaded.parseWhatsNewVersions;
}

const cleanups: Array<() => void> = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const SAMPLE_WHATS_NEW = `# What's New

## Unreleased

- Not yet released.

## 0.16.0 - 2026-12-20

### Added

- Future feature.

## 0.15.0 - 2026-12-06

### Workspace modes

- Use \`--workspace-mode NAME\` and \`--list-workspace-modes\`.

## [0.14.0] - 2026-11-25

### Added

- Initial workspace modes.
`;

describe("parseWhatsNew and version helpers", () => {
  it("parses versioned sections and skips Unreleased", () => {
    const entries = parseWhatsNew(SAMPLE_WHATS_NEW);
    expect(entries.map((e) => `${e.major}.${e.minor}.${e.patch}`)).toEqual([
      "0.16.0",
      "0.15.0",
      "0.14.0",
    ]);
    expect(entries[1]?.content).toContain("--workspace-mode NAME");
    expect(entries[2]?.content).toContain("## [0.14.0] - 2026-11-25");
  });

  it("handles CRLF line endings, fenced code blocks, and rejects non-semver headings", () => {
    const entries = parseWhatsNew(
      "# What's New\r\n\r\n## Notes\r\nIgnored\r\n\r\n## 0.15.0\r\n\r\n```md\r\n## 0.99.0\r\n```\r\n\r\n- Item\r\n",
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({
      major: 0,
      minor: 15,
      patch: 0,
      content: "## 0.15.0\n\n```md\n## 0.99.0\n```\n\n- Item",
    });
  });

  it("parses and compares semver core versions", () => {
    expect(parseVersionCore("0.15.0")).toEqual({ major: 0, minor: 15, patch: 0 });
    expect(parseVersionCore("v0.15.0-rc.1")).toEqual({ major: 0, minor: 15, patch: 0 });
    expect(parseVersionCore("1.8.0+ps.0.15.0")).toEqual({ major: 1, minor: 8, patch: 0 });
    expect(parseVersionCore("invalid")).toBeUndefined();
    expect(parseVersionCore("0.15.0abc")).toBeUndefined();
    expect(
      compareVersionCore({ major: 0, minor: 15, patch: 0 }, { major: 0, minor: 14, patch: 9 }),
    ).toBeGreaterThan(0);
  });

  it("parses the repository WHATS_NEW.md with an entry for the current product version", async () => {
    const parseWhatsNewVersions = await loadBuildWhatsNewVersions();
    const path = resolveWhatsNewPath({ compiled: false });
    const content = readFileSync(path, "utf8");
    const entries = parseWhatsNew(content);
    const current = parseVersionCore(PRODUCT_VERSION);
    expect(current).toBeDefined();
    expect(entries.some((entry) => compareVersionCore(entry, current!) === 0)).toBe(true);
    expect(entries.map(formatVersionCore)).toEqual(parseWhatsNewVersions(content));
  });

  it("matches the release validator version parser across tricky fixtures", async () => {
    const parseWhatsNewVersions = await loadBuildWhatsNewVersions();
    const fixtures = [
      SAMPLE_WHATS_NEW,
      "# What's New\r\n\r\n## [0.14.0] - 2026-11-25\r\n\r\n```\r\n## 0.99.0\r\n```\r\n\r\n##\t0.15.0\r\n",
      "## 0.15.0\n  ~~~\n## 0.16.0\n  ~~~\n## 0.14.0\n",
      "## 0.15.0\n```md\n## 0.16.0\n",
    ];
    for (const fixture of fixtures) {
      expect(parseWhatsNew(fixture).map(formatVersionCore)).toEqual(parseWhatsNewVersions(fixture));
    }
  });

  it("resolves compiled WHATS_NEW.md beside the real executable path", () => {
    const root = createTempDir("pi-sandbox-whats-new-exec-");
    const libexec = join(root, "libexec");
    const bin = join(root, "bin");
    mkdirSync(libexec);
    mkdirSync(bin);
    const realBinary = join(libexec, "pi-sandbox");
    const symlinkBinary = join(bin, "pi-sandbox");
    writeFileSync(realBinary, "");
    symlinkSync(realBinary, symlinkBinary);

    expect(resolveWhatsNewPath({ compiled: true, execPath: symlinkBinary })).toBe(
      join(realpathSync(libexec), "WHATS_NEW.md"),
    );
  });
});

describe("createManagedChangelogProvider", () => {
  it("stays quiet on a fresh install and records the current product version", () => {
    const dir = createTempDir("pi-sandbox-whats-new-fresh-");
    const whatsNewPath = join(dir, "WHATS_NEW.md");
    const agentDir = join(dir, "agent");
    mkdirSync(agentDir);
    writeFileSync(whatsNewPath, SAMPLE_WHATS_NEW);

    const provider = createManagedChangelogProvider({
      agentDir,
      currentVersion: "0.15.0",
      whatsNewPath,
    });

    expect(provider.getStartupChangelog()).toBeUndefined();
    const statePath = join(agentDir, "pi-sandbox", "changelog.json");
    expect(JSON.parse(readFileSync(statePath, "utf8"))).toEqual({
      version: 1,
      lastSeenVersion: "0.15.0",
    });
    expect(statSync(statePath).mode & 0o777).toBe(0o600);
  });

  it("shows the latest eligible entry once for existing users upgrading into managed What's New", () => {
    const dir = createTempDir("pi-sandbox-whats-new-upgrade-");
    const whatsNewPath = join(dir, "WHATS_NEW.md");
    const agentDir = join(dir, "agent");
    mkdirSync(agentDir);
    writeFileSync(whatsNewPath, SAMPLE_WHATS_NEW);
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ lastChangelogVersion: "1.8.0" }),
    );

    const provider = createManagedChangelogProvider({
      agentDir,
      currentVersion: "0.15.0",
      whatsNewPath,
    });

    const first = provider.getStartupChangelog();
    expect(first).toContain("## 0.15.0 - 2026-12-06");
    expect(first).not.toContain("0.16.0");
    expect(first).not.toContain("0.14.0");
    // Does not touch Pi's settings.json.
    expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"))).toEqual({
      lastChangelogVersion: "1.8.0",
    });
    // Second launch is silent.
    expect(provider.getStartupChangelog()).toBeUndefined();
  });

  it("shows entries newer than lastSeenVersion up to currentVersion and advances state", () => {
    const dir = createTempDir("pi-sandbox-whats-new-advance-");
    const whatsNewPath = join(dir, "WHATS_NEW.md");
    const agentDir = join(dir, "agent");
    mkdirSync(join(agentDir, "pi-sandbox"), { recursive: true });
    writeFileSync(whatsNewPath, SAMPLE_WHATS_NEW);
    writeFileSync(
      join(agentDir, "pi-sandbox", "changelog.json"),
      JSON.stringify({ version: 1, lastSeenVersion: "0.14.0" }),
    );

    const provider = createManagedChangelogProvider({
      agentDir,
      currentVersion: "0.16.0",
      whatsNewPath,
    });

    const startup = provider.getStartupChangelog();
    expect(startup).toContain("## 0.16.0 - 2026-12-20");
    expect(startup).toContain("## 0.15.0 - 2026-12-06");
    expect(startup).not.toContain("0.14.0");
    // Newest entry appears first so collapsed changelog picks the latest version.
    expect(startup!.indexOf("0.16.0")).toBeLessThan(startup!.indexOf("0.15.0"));
    expect(provider.getStartupChangelog()).toBeUndefined();
  });

  it("returns eligible entries oldest-to-newest for /changelog and hides future versions", () => {
    const dir = createTempDir("pi-sandbox-whats-new-full-");
    const whatsNewPath = join(dir, "WHATS_NEW.md");
    const agentDir = join(dir, "agent");
    mkdirSync(agentDir);
    // Intentionally out of order to verify sorting is order-independent.
    writeFileSync(
      whatsNewPath,
      "# What's New\n\n## 0.14.0\n\n- Old\n\n## 0.16.0\n\n- Future\n\n## 0.15.0\n\n- Current\n",
    );

    const provider = createManagedChangelogProvider({
      agentDir,
      currentVersion: "0.15.0",
      whatsNewPath,
    });

    const full = provider.getFullChangelog();
    expect(full).toBeDefined();
    expect(full).toContain("## 0.14.0");
    expect(full).toContain("## 0.15.0");
    expect(full).not.toContain("## 0.16.0");
    expect(full!.indexOf("0.14.0")).toBeLessThan(full!.indexOf("0.15.0"));
  });

  it("sorts startup entries newest-first regardless of WHATS_NEW.md order", () => {
    const dir = createTempDir("pi-sandbox-whats-new-order-");
    const whatsNewPath = join(dir, "WHATS_NEW.md");
    const agentDir = join(dir, "agent");
    mkdirSync(join(agentDir, "pi-sandbox"), { recursive: true });
    writeFileSync(whatsNewPath, "# What's New\n\n## 0.15.0\n\n- Middle\n\n## 0.16.0\n\n- Latest\n");
    writeFileSync(
      join(agentDir, "pi-sandbox", "changelog.json"),
      JSON.stringify({ version: 1, lastSeenVersion: "0.14.0" }),
    );

    const provider = createManagedChangelogProvider({
      agentDir,
      currentVersion: "0.16.0",
      whatsNewPath,
    });

    const startup = provider.getStartupChangelog();
    expect(startup).toBeDefined();
    expect(startup!.indexOf("0.16.0")).toBeLessThan(startup!.indexOf("0.15.0"));
  });

  it("does not advance changelog.json when WHATS_NEW.md is unreadable or missing", () => {
    const dir = createTempDir("pi-sandbox-whats-new-unreadable-");
    const agentDir = join(dir, "agent");
    mkdirSync(join(agentDir, "pi-sandbox"), { recursive: true });
    const statePath = join(agentDir, "pi-sandbox", "changelog.json");
    writeFileSync(statePath, JSON.stringify({ version: 1, lastSeenVersion: "0.14.0" }));

    const missingPath = join(dir, "WHATS_NEW.md");
    const provider = createManagedChangelogProvider({
      agentDir,
      currentVersion: "0.15.0",
      whatsNewPath: missingPath,
    });

    // Missing file returns undefined and leaves lastSeenVersion at 0.14.0.
    expect(provider.getStartupChangelog()).toBeUndefined();
    expect(JSON.parse(readFileSync(statePath, "utf8"))).toEqual({
      version: 1,
      lastSeenVersion: "0.14.0",
    });

    // Once WHATS_NEW.md is restored, the 0.15.0 notes appear and state advances.
    writeFileSync(missingPath, SAMPLE_WHATS_NEW);
    const recovered = provider.getStartupChangelog();
    expect(recovered).toContain("## 0.15.0 - 2026-12-06");
    expect(JSON.parse(readFileSync(statePath, "utf8"))).toEqual({
      version: 1,
      lastSeenVersion: "0.15.0",
    });
  });

  it("does not downgrade lastSeenVersion when running an older version", () => {
    const dir = createTempDir("pi-sandbox-whats-new-downgrade-");
    const whatsNewPath = join(dir, "WHATS_NEW.md");
    const agentDir = join(dir, "agent");
    mkdirSync(join(agentDir, "pi-sandbox"), { recursive: true });
    writeFileSync(whatsNewPath, SAMPLE_WHATS_NEW);
    const statePath = join(agentDir, "pi-sandbox", "changelog.json");
    writeFileSync(statePath, JSON.stringify({ version: 1, lastSeenVersion: "0.16.0" }));

    const provider = createManagedChangelogProvider({
      agentDir,
      currentVersion: "0.15.0",
      whatsNewPath,
    });

    expect(provider.getStartupChangelog()).toBeUndefined();
    expect(JSON.parse(readFileSync(statePath, "utf8"))).toEqual({
      version: 1,
      lastSeenVersion: "0.16.0",
    });
  });

  it("recovers quietly from corrupt state and refuses symlinked state or changelog files", () => {
    const dir = createTempDir("pi-sandbox-whats-new-safety-");
    const agentDir = join(dir, "agent");
    mkdirSync(join(agentDir, "pi-sandbox"), { recursive: true });
    const target = join(dir, "secret.txt");
    writeFileSync(target, "keep");

    // Corrupt regular state file is reset cleanly without crashing.
    const whatsNewPath = join(dir, "WHATS_NEW.md");
    writeFileSync(whatsNewPath, SAMPLE_WHATS_NEW);
    const statePath = join(agentDir, "pi-sandbox", "changelog.json");
    writeFileSync(statePath, "{corrupt");

    const provider = createManagedChangelogProvider({
      agentDir,
      currentVersion: "0.15.0",
      whatsNewPath,
    });
    expect(provider.getStartupChangelog()).toBeUndefined();
    expect(JSON.parse(readFileSync(statePath, "utf8"))).toEqual({
      version: 1,
      lastSeenVersion: "0.15.0",
    });

    // Symlinked state file is never overwritten.
    rmSync(statePath);
    symlinkSync(target, statePath);
    expect(provider.getStartupChangelog()).toBeUndefined();
    expect(lstatSync(statePath).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("keep");

    // Symlinked WHATS_NEW.md is ignored cleanly.
    const symlinkWhatsNew = join(dir, "SYMLINK_WHATS_NEW.md");
    symlinkSync(whatsNewPath, symlinkWhatsNew);
    const symlinkProvider = createManagedChangelogProvider({
      agentDir,
      currentVersion: "0.15.0",
      whatsNewPath: symlinkWhatsNew,
    });
    expect(symlinkProvider.getFullChangelog()).toBeUndefined();
  });

  it("tolerates missing WHATS_NEW.md and unwritable agent directories", () => {
    const dir = createTempDir("pi-sandbox-whats-new-ro-");
    const agentDir = join(dir, "agent");
    mkdirSync(agentDir);
    chmodSync(agentDir, 0o500);
    try {
      const provider = createManagedChangelogProvider({
        agentDir,
        currentVersion: "0.15.0",
        whatsNewPath: join(dir, "missing.md"),
      });
      expect(provider.getStartupChangelog()).toBeUndefined();
      expect(provider.getFullChangelog()).toBeUndefined();
    } finally {
      chmodSync(agentDir, 0o700);
    }
  });
});
