import { selectedTestToolBundle } from "../../../../tests/support/tool-bundle.js";
import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  LINUX_TOOL_COMMANDS,
  resolveDirectToolCommands,
  type SandboxExecutor,
} from "../runtime/index.js";
import {
  executeEdit,
  executeFind,
  executeGrep,
  executeLs,
  executeRead,
  executeWrite,
} from "./executor-operations.js";

const toolBundle = selectedTestToolBundle();

function scriptedExecutor(
  handler: Parameters<typeof createExecutor>[0],
): SandboxExecutor & { readonly calls: Parameters<typeof handler>[0][] } {
  return createExecutor(handler);
}

function createExecutor(
  handler: (
    request: Parameters<SandboxExecutor["execute"]>[0],
    options: Parameters<SandboxExecutor["execute"]>[1],
  ) => ReturnType<SandboxExecutor["execute"]>,
): SandboxExecutor & { readonly calls: Parameters<typeof handler>[0][] } {
  const calls: Parameters<typeof handler>[0][] = [];
  return {
    cwd: "/work/project",
    home: "/run/pi-sandbox/home",
    commands: LINUX_TOOL_COMMANDS,
    calls,
    probe: () => Promise.resolve(),
    close: () => Promise.resolve(),
    execute(request, options) {
      calls.push(request);
      return handler(request, options);
    },
  };
}

function result(stdout: Buffer | string, exitCode = 0, stderr = "") {
  return Promise.resolve({
    exitCode,
    signal: null,
    stdout: typeof stdout === "string" ? Buffer.from(stdout) : stdout,
    stderr: Buffer.from(stderr),
  });
}

describe("extension-owned tool semantics", () => {
  it("quotes selected executable paths in shell bodies and cleanup traps", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "pi-tools-"));
    const bin = path.join(root, "quote' space $(false) `false`");
    const log = path.join(root, "calls");
    try {
      await mkdir(bin);
      const commands = { ...LINUX_TOOL_COMMANDS };
      for (const name of ["mkdir", "chmod", "cat", "mv", "rm"] as const) {
        commands[name] = path.join(bin, name);
        await writeFile(
          commands[name],
          `#!/bin/sh\nprintf '%s\\n' '${name}' >> "$BUNDLE_TEST_LOG"\n${name === "cat" ? "exec /bin/cat" : name === "mv" ? "exit 31" : "exit 0"}\n`,
          { mode: 0o755 },
        );
      }
      await writeFile(path.join(root, "target"), "original");
      const executor = createExecutor((request) => {
        const executed = spawnSync(request.argv[0], request.argv.slice(1), {
          cwd: root,
          input: request.stdin,
          env: { PATH: "/usr/bin:/bin", BUNDLE_TEST_LOG: log },
        });
        if (executed.error) throw executed.error;
        return Promise.resolve({
          exitCode: executed.status,
          signal: executed.signal,
          stdout: executed.stdout,
          stderr: executed.stderr,
        });
      });
      Object.assign(executor, { cwd: root, commands });
      await expect(
        executeWrite(executor, { path: "target", content: "replacement" }, root),
      ).rejects.toThrow("31");
      expect((await readFile(log, "utf8")).trim().split("\n")).toEqual([
        "mkdir",
        "cat",
        "chmod",
        "mv",
        "rm",
        "rm",
      ]);
      expect(await readFile(path.join(root, "target"), "utf8")).toBe("original");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("translates structured operation commands through the executor profile", async () => {
    const executor = createExecutor((request) => result(request.argv.join("\n")));
    const portableCommands = Object.fromEntries(
      Object.keys(LINUX_TOOL_COMMANDS).map((name) => [name, `/portable/${name}`]),
    ) as SandboxExecutor["commands"];
    Object.assign(executor, { commands: portableCommands });

    await executeWrite(executor, { path: "a.txt", content: "value" }, executor.cwd);
    const request = executor.calls[0];
    expect(request?.argv[0]).toBe("/portable/sh");
    expect(request?.argv[2]).toContain("/portable/mkdir");
    expect(request?.argv[2]).toContain("/portable/chmod");
    expect(request?.argv[2]).toContain("/portable/mv");
    expect(request?.argv[2]).not.toMatch(/\/(?:bin|usr\/bin)\/(?:mkdir|chmod|mv)/u);

    const editExecutor = createExecutor((editRequest) =>
      editRequest.argv[0] === "/portable/cat" ? result("old\n") : result(""),
    );
    Object.assign(editExecutor, { commands: portableCommands });
    await executeEdit(
      editExecutor,
      { path: "a.txt", edits: [{ oldText: "old", newText: "new" }] },
      editExecutor.cwd,
    );
    const editRequest = editExecutor.calls.find(
      (call) => call.argv[0] === "/portable/sh" && call.argv.includes("-c"),
    );
    expect(editRequest?.argv[2]).toContain("/portable/sha256sum");
    expect(editRequest?.argv[2]).not.toContain("/usr/portable/sha256sum");
  });

  it("reads offsets without transferring the whole file and supports images larger than 8 MiB", async () => {
    const textExecutor = scriptedExecutor((request) =>
      request.argv[0] === "/usr/bin/file"
        ? result("text/plain\n")
        : result("two\nthree\n", 0, "PI_SANDBOX_TOTAL_LINES=4\nPI_SANDBOX_FIRST_LINE_BYTES=4\n"),
    );
    const text = await executeRead(
      textExecutor,
      { path: "large.txt", offset: 2, limit: 2 },
      textExecutor.cwd,
    );
    expect(text.content[0]).toMatchObject({
      type: "text",
      text: "two\nthree\n\n[1 more lines in file. Use offset=4 to continue.]",
    });
    expect(textExecutor.calls.at(-1)?.argv).toContain("2");

    // A decoder must safely reject an invalid oversized image rather than returning its raw
    // multi-megabyte payload to the model. The sandbox transfer ceiling still permits images
    // beyond the text preview limit so valid images can be resized in extension memory.
    const imageBytes = Buffer.alloc(9 * 1024 * 1024, 7);
    const imageExecutor = scriptedExecutor((request) =>
      request.argv[0] === "/usr/bin/file" ? result("image/png\n") : result(imageBytes),
    );
    const image = await executeRead(imageExecutor, { path: "large.png" }, imageExecutor.cwd);
    expect(image.content).toEqual([
      {
        type: "text",
        text: "Read image file [image/png]\nImage could not be safely resized for the model.",
      },
    ]);
    expect(imageExecutor.calls.at(-1)?.maxOutputBytes).toBe(64 * 1024 * 1024);
  });

  it("writes in one cancellable sandbox child with normalized absolute paths", async () => {
    const controller = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    const executor = scriptedExecutor((request, options) => {
      if (request.argv[0] === "/bin/rm") return result("");
      receivedSignal = options?.signal;
      expect(request.stdin).toBe("contents");
      expect(request.argv).toContain("/work/project/nested");
      expect(request.argv).toContain("/work/project/nested/a.txt");
      expect(request.argv.at(-1)).toMatch(/^\/work\/project\/nested\/\.a\.txt\.pi-sandbox-write-/u);
      return result("");
    });
    await executeWrite(
      executor,
      { path: "nested/a.txt", content: "contents" },
      executor.cwd,
      controller.signal,
    );
    expect(receivedSignal).toBe(controller.signal);
    expect(executor.calls[0]?.argv[2]).toContain("/bin/mv -fT");
  });

  it("fails rather than moving a file into an existing directory target", async () => {
    const executor = scriptedExecutor((request) =>
      request.argv[0] === "/bin/rm" ? result("") : result("", 1, "cannot overwrite directory"),
    );
    await expect(
      executeWrite(executor, { path: "existing-directory", content: "value" }, executor.cwd),
    ).rejects.toThrow("cannot overwrite directory");
    expect(executor.calls[0]?.argv[2]).toContain("/bin/mv -fT");
    expect(executor.calls.at(-1)?.argv[0]).toBe("/bin/rm");
  });

  it.each([
    ["~/folder\u202Fname/a.txt", "/run/pi-sandbox/home/folder\u202Fname/a.txt"],
    ["@~/folder\u202Fname/a.txt", "/work/project/@~/folder\u202Fname/a.txt"],
    ["@types/foo", "/work/project/@types/foo"],
  ])("expands only explicit tool-home syntax in %s", async (path, expected) => {
    const executor = scriptedExecutor(() => result(""));
    await executeWrite(executor, { path, content: "value" }, executor.cwd);
    expect(executor.calls[0]?.argv).toContain(expected);
  });

  it("serializes same-path mutations while allowing different paths in parallel", async () => {
    const started: string[] = [];
    const releases = new Map<string, () => void>();
    const executor = scriptedExecutor((request) => {
      if (request.argv[0] === "/bin/rm") return result("");
      const target = request.argv.at(-2) ?? "";
      started.push(target);
      return new Promise((resolveResult) => {
        releases.set(target, () =>
          resolveResult({
            exitCode: 0,
            signal: null,
            stdout: Buffer.alloc(0),
            stderr: Buffer.alloc(0),
          }),
        );
      });
    });
    const first = executeWrite(executor, { path: "same.txt", content: "one" }, executor.cwd);
    await vi.waitFor(() => expect(started).toContain("/work/project/same.txt"));
    const second = executeWrite(executor, { path: "same.txt", content: "two" }, executor.cwd);
    const other = executeWrite(executor, { path: "other.txt", content: "other" }, executor.cwd);
    await vi.waitFor(() => expect(started).toContain("/work/project/other.txt"));
    expect(started.filter((path) => path === "/work/project/same.txt")).toHaveLength(1);
    releases.get("/work/project/other.txt")?.();
    releases.get("/work/project/same.txt")?.();
    await first;
    await vi.waitFor(() =>
      expect(started.filter((path) => path === "/work/project/same.txt")).toHaveLength(2),
    );
    releases.get("/work/project/same.txt")?.();
    await Promise.all([second, other]);
  });

  it("serializes edits and writes by literal path while lookalikes proceed independently", async () => {
    let releaseEdit = (): void => undefined;
    let editCommitStarted = false;
    const writes: string[] = [];
    const executor = scriptedExecutor((request) => {
      if (request.argv[0] === "/bin/cat") return result("old\n");
      if (request.argv[0] === "/bin/rm") return result("");
      if (request.argv.includes("pi-sandbox-edit")) {
        editCommitStarted = true;
        return new Promise((resolveResult) => {
          releaseEdit = () =>
            resolveResult({
              exitCode: 0,
              signal: null,
              stdout: Buffer.alloc(0),
              stderr: Buffer.alloc(0),
            });
        });
      }
      writes.push(request.argv.at(-2) ?? "");
      return result("");
    });
    const edit = executeEdit(
      executor,
      { path: "@same\u202Ffile.txt", edits: [{ oldText: "old", newText: "new" }] },
      executor.cwd,
    );
    await vi.waitFor(() => expect(editCommitStarted).toBe(true));
    const write = executeWrite(
      executor,
      { path: "./@same\u202Ffile.txt", content: "replacement" },
      executor.cwd,
    );
    const other = executeWrite(executor, { path: "same file.txt", content: "other" }, executor.cwd);
    try {
      await vi.waitFor(() => expect(writes).toEqual(["/work/project/same file.txt"]));
    } finally {
      releaseEdit();
      await Promise.all([edit, write, other]);
    }
    expect(writes).toEqual(["/work/project/same file.txt", "/work/project/@same\u202Ffile.txt"]);
  });

  it("reports read offsets beyond EOF", async () => {
    const executor = scriptedExecutor((request) =>
      request.argv[0] === "/usr/bin/file"
        ? result("text/plain\n")
        : result("", 0, "PI_SANDBOX_TOTAL_LINES=3\nPI_SANDBOX_FIRST_LINE_BYTES=0\n"),
    );
    await expect(executeRead(executor, { path: "a.txt", offset: 4 }, executor.cwd)).rejects.toThrow(
      "beyond end of file (3 lines total)",
    );
  });

  it("rejects missing paths and directories before reading", async () => {
    for (const stderr of ["No such file", "not a regular file"]) {
      const executor = scriptedExecutor((request) =>
        request.argv[0] === "/usr/bin/test" ? result("", 1, stderr) : result("unexpected"),
      );
      await expect(executeRead(executor, { path: "bad" }, executor.cwd)).rejects.toThrow(stderr);
      expect(executor.calls).toHaveLength(1);
    }
  });

  it("handles BMP as an image and emits the stock first-line continuation guidance", async () => {
    const bmp = scriptedExecutor((request) => {
      if (request.argv[0] === "/usr/bin/test") return result("");
      if (request.argv[0] === "/usr/bin/file") return result("image/bmp\n");
      return result(Buffer.alloc(1024, 1));
    });
    const image = await executeRead(bmp, { path: "image.bmp" }, bmp.cwd);
    const imageNote = image.content[0];
    expect(imageNote?.type).toBe("text");
    if (imageNote?.type === "text") expect(imageNote.text).toContain("Read image file [image/bmp]");

    const longLine = "x".repeat(60 * 1024);
    const text = scriptedExecutor((request) => {
      if (request.argv[0] === "/usr/bin/test") return result("");
      if (request.argv[0] === "/usr/bin/file") return result("text/plain\n");
      return result(
        longLine,
        0,
        `PI_SANDBOX_TOTAL_LINES=1\nPI_SANDBOX_FIRST_LINE_BYTES=${longLine.length}\n`,
      );
    });
    const read = await executeRead(text, { path: "long.txt" }, text.cwd);
    const note = read.content[0];
    expect(note?.type).toBe("text");
    if (note?.type === "text") {
      expect(note.text).toContain("[Line 1 is 60.0KB, exceeds 50.0KB limit.");
      expect(note.text).toContain("Use bash: sed -n '1p'");
    }
  });

  it("applies unique non-overlapping edits, preserves BOM/CRLF, and performs a stale-file hash check", async () => {
    let written: string | Uint8Array | undefined;
    const executor = scriptedExecutor((request) => {
      if (request.argv[0] === "/bin/cat") return result(Buffer.from("\uFEFFold\r\nline\r\n"));
      if (request.argv[0] === "/bin/rm") return result("");
      written = request.stdin;
      expect(request.argv[2]).toContain("sha256sum");
      expect(request.argv.at(-2)).toMatch(/^[a-f0-9]{64}$/u);
      expect(request.argv.at(-1)).toMatch(/^\/work\/project\/\.a\.txt\.pi-sandbox-edit-/u);
      return result("");
    });
    await executeEdit(
      executor,
      { path: "a.txt", edits: [{ oldText: "old\nline", newText: "new\nline" }] },
      executor.cwd,
    );
    expect(written).toBe("\uFEFFnew\r\nline\r\n");

    const ambiguous = scriptedExecutor(() => result("same same"));
    await expect(
      executeEdit(
        ambiguous,
        { path: "a.txt", edits: [{ oldText: "same", newText: "new" }] },
        ambiguous.cwd,
      ),
    ).rejects.toThrow("not unique");
    expect(ambiguous.calls).toHaveLength(1);
  });

  it("lists directories truthfully and preserves directory suffixes", async () => {
    const executor = scriptedExecutor(() => result("Dir\td\0z.txt\tf\0"));
    const listed = await executeLs(executor, { path: "." }, executor.cwd);
    expect(listed.content[0].text).toBe("Dir/\nz.txt");

    const regularFile = scriptedExecutor(() => result("", 20, "Not a directory: /work/a.txt"));
    await expect(executeLs(regularFile, { path: "/work/a.txt" }, regularFile.cwd)).rejects.toThrow(
      "Not a directory",
    );
  });

  it("finds files using basename and path-aware GNU find glob semantics", async () => {
    const executor = scriptedExecutor((request) =>
      request.argv.includes("src/*.ts")
        ? result("/work/project/src/a.ts\0")
        : result("/work/project/src/a.ts\0/work/project/root.ts\0"),
    );
    const basename = await executeFind(executor, { pattern: "*.ts" }, executor.cwd);
    expect(basename.content[0].text).toBe("src/a.ts\nroot.ts");
    const pathMatch = await executeFind(executor, { pattern: "src/*.ts" }, executor.cwd);
    expect(pathMatch.content[0].text).toBe("src/a.ts");
    const limited = await executeFind(executor, { pattern: "*.ts", limit: 1 }, executor.cwd);
    expect(limited.details).toEqual({ resultLimitReached: 1 });
    expect(executor.calls.at(-1)?.argv).toEqual(expect.arrayContaining(["base", "*.ts", "2"]));
  });

  it("sizes ls capture for limit plus one maximum-length names", async () => {
    const executor = scriptedExecutor(() => result("a\tf\0"));
    await executeLs(executor, { path: ".", limit: 500 }, executor.cwd);
    expect(executor.calls[0]?.maxOutputBytes).toBe(501 * 258);
  });

  it("limits grep by matches while retaining context lines", async () => {
    const executor = scriptedExecutor(() =>
      result(
        [
          [1, ":first"],
          [2, "-context"],
          [4, ":second"],
          [5, "-context"],
          [7, ":third"],
        ]
          .map(([line, text]) => `a\0${line}${text}\n`)
          .join(""),
      ),
    );
    const grepped = await executeGrep(
      executor,
      { pattern: "x", context: 1, limit: 2 },
      executor.cwd,
    );
    expect(grepped.content[0].text).toBe("a:1:first\na-2-context\n--\na:4:second\na-5-context");
    expect(grepped.details).toEqual({ matchLimitReached: 2 });
  });
  it("uses unambiguous native grep records for file limits and context across files", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "pi-grep-records-"));
    try {
      const executor = createExecutor((request) => {
        const executed = spawnSync(request.argv[0], request.argv.slice(1), {
          cwd: root,
          env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
          maxBuffer: 1024 * 1024,
          timeout: 5000,
        });
        if (executed.error) throw executed.error;
        return Promise.resolve({
          exitCode: executed.status,
          signal: executed.signal,
          stdout: executed.stdout,
          stderr: executed.stderr,
        });
      });
      Object.assign(executor, {
        cwd: root,
        commands: await resolveDirectToolCommands(process.platform, toolBundle),
      });
      for (const [index, name] of ["normal.txt", "part:99:name.txt", "line\nbreak.txt"].entries()) {
        const directory = path.join(root, String(index));
        await mkdir(directory);
        const file = path.join(directory, name);
        await writeFile(file, "before:99:context\nneedle one\nafter\ngap\nneedle two\nlast\n");
        for (const target of [file, directory]) {
          const found = await executeGrep(
            executor,
            { path: target, pattern: "needle", context: 1, limit: 1 },
            root,
          );
          expect(found.content[0].text).toContain(`${file}:2:needle one`);
          expect(found.content[0].text).toContain(`${file}-1-before:99:context`);
          expect(found.content[0].text).toContain(`${file}-3-after`);
          expect(found.content[0].text).not.toContain("needle two");
          expect(found.details).toEqual({ matchLimitReached: 1 });
        }
      }
      const directory = path.join(root, "multiple-files");
      await mkdir(directory);
      const files = ["alpha.txt", "part:42:beta.txt"].map((name) => path.join(directory, name));
      for (const file of files) await writeFile(file, "before\nneedle\nafter\n");
      const found = await executeGrep(
        executor,
        { path: directory, pattern: "needle", context: 1 },
        root,
      );
      // File traversal order is unspecified; each file must form one complete group.
      const groups = found.content[0].text.split("\n--\n");
      expect(groups).toHaveLength(2);
      expect(new Set(groups)).toEqual(
        new Set(files.map((file) => `${file}-1-before\n${file}:2:needle\n${file}-3-after`)),
      );
      expect(found.details).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps native lone-CR context numbering and ignores ripgrep configuration", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "pi-grep-context-"));
    try {
      const config = path.join(root, "rg-config");
      await writeFile(config, "--fixed-strings\n");
      const executor = createExecutor((request) => {
        const executed = spawnSync(request.argv[0], request.argv.slice(1), {
          cwd: root,
          env: { PATH: "/usr/bin:/bin", LC_ALL: "C", RIPGREP_CONFIG_PATH: config },
          maxBuffer: 1024 * 1024,
          timeout: 5000,
        });
        if (executed.error) throw executed.error;
        return Promise.resolve({
          exitCode: executed.status,
          signal: executed.signal,
          stdout: executed.stdout,
          stderr: executed.stderr,
        });
      });
      Object.assign(executor, {
        cwd: root,
        commands: await resolveDirectToolCommands(process.platform, toolBundle),
      });
      const file = path.join(root, "input.txt");
      await writeFile(file, "before\rprogress\nneedle\nafter");
      const context = await executeGrep(
        executor,
        { path: file, pattern: "needle", context: 1 },
        root,
      );
      expect(context.content[0].text).toBe(
        `${file}-1-before\rprogress\n${file}:2:needle\n${file}-3-after`,
      );
      await writeFile(file, "aXb\na.b\n");
      const regex = await executeGrep(executor, { path: file, pattern: "a.b" }, root);
      expect(regex.content[0].text).toContain(":1:aXb");
      expect(regex.content[0].text).toContain(":2:a.b");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports a bounded partial grep capture without pretending the search completed", async () => {
    const executor = scriptedExecutor(() => result(`file\0${1}:${"a".repeat(110_000)}`));
    const found = await executeGrep(executor, { pattern: "a" }, executor.cwd);
    expect(found.content[0].text).toContain("capture limit; refine the search");
    expect(found.content[0].text).toContain("file:1:");
    expect(found.content[0].text.length).toBeLessThan(1024);
    expect(found.details).toMatchObject({ captureLimitReached: 102400, linesTruncated: true });
  });
});
