import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCratesIndex } from "../checks/crates-index.mjs";
import { test } from "node:test";
import {
  auditNpm,
  auditClientSbom,
  auditPiDependencies,
  verifyServiceArchive,
  checkCargoReport,
  checkFindings,
  checkServiceSbom,
  clientPackages,
  npmLockPackages,
} from "../checks/release-advisories.mjs";

const advisory = {
  url: "https://github.com/advisories/GHSA-rfgr-cjwv-66j6",
  vulnerable_versions: ">=7.0.0 <7.8.6",
  severity: "moderate",
};
const json = (data) => async () => globalThis.Response.json(data);

test("bulk npm check includes dev, nested, aliased and optional packages without local paths or links", async () => {
  const packages = npmLockPackages({
    lockfileVersion: 3,
    packages: {
      "": { name: "private", version: "1.0.0" },
      "packages/workspace": { version: "2.0.0" },
      "node_modules/@scope/workspace": {
        link: true,
        resolved: "packages/workspace",
      },
      "node_modules/semver": { version: "7.8.6" },
      "node_modules/tool/node_modules/semver": { version: "7.8.5", dev: true },
      "node_modules/other/node_modules/alias": {
        name: "semver",
        version: "7.8.5",
      },
      "node_modules/@scope/optional": { version: "2.3.4", optional: true },
    },
  });
  const request = async (url, options) => {
    assert.equal(url, "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), {
      semver: ["7.8.6", "7.8.5"],
      "@scope/optional": ["2.3.4"],
    });
    return globalThis.Response.json({ semver: [advisory] });
  };
  await assert.rejects(auditNpm("Pi", packages, request), (error) => {
    assert.match(error.message, /GHSA-rfgr-cjwv-66j6 semver@7\.8\.5 moderate/);
    assert.doesNotMatch(error.message, /7\.8\.6/);
    return true;
  });
  await assert.rejects(auditNpm("Sandbox", packages, json({})), /positive control/);
  await auditNpm("Sandbox", [{ name: "semver", version: "7.8.6" }], json({ semver: [advisory] }));
});

test("unavailable or malformed advisory data and empty inventories fail verification", async () => {
  const packages = [{ name: "semver", version: "7.8.5" }];
  for (const request of [
    async () => {
      throw new Error("unavailable");
    },
    async () => new globalThis.Response("denied", { status: 403 }),
    json(null),
    json([]),
    json({ error: "failed" }),
    json({ semver: [{}] }),
    json({ semver: [{ ...advisory, vulnerable_versions: "invalid" }] }),
  ])
    await assert.rejects(auditNpm("client", packages, request), /unavailable|403|Invalid npm/);
  await assert.rejects(auditNpm("empty", [], json({})), /no npm packages/);
  await assert.rejects(
    auditNpm("invalid", [{ name: "x", version: "latest" }], json({})),
    /invalid package/,
  );
  assert.throws(() => npmLockPackages({}), /Invalid npm lockfile/);
});

test("exceptions require an exact advisory, name, version, reason and future expiry", () => {
  const finding = {
    id: "GHSA-rfgr-cjwv-66j6",
    name: "semver",
    version: "7.8.5",
    detail: "test",
  };
  const exception = {
    id: finding.id,
    name: finding.name,
    version: finding.version,
    reason: "test fixture",
    expires: "2026-12-02",
  };
  const check = (override) =>
    checkFindings("fixture", [finding], [{ ...exception, ...override }], new Date("2026-12-01"));
  check({});
  for (const other of [{ id: "another" }, { name: "*" }, { version: "7.8.4" }])
    assert.throws(() => check(other), /unresolved/);
  for (const invalid of [
    { reason: " " },
    { unchecked: true },
    { expires: "2026-13-01" },
    { version: "v7.8.5" },
    { version: "7.x" },
    { expires: "2026-12-01" },
    { expires: "2027-02-29" },
  ])
    assert.throws(() => check(invalid), /Invalid or expired/);
});

const cargo = {
  database: { "last-commit": "a".repeat(40), "advisory-count": 123 },
  lockfile: { "dependency-count": 2 },
  settings: {
    target_arch: [],
    target_os: [],
    ignore: [],
    severity: null,
    informational_warnings: ["unmaintained", "unsound", "notice"],
  },
  vulnerabilities: { found: false, count: 0, list: [] },
  warnings: {},
};
test("cargo audit rejects incomplete, suppressed and inconsistent scans", () => {
  checkCargoReport(cargo, 0, 2);
  for (const patch of [
    { database: {} },
    { lockfile: { "dependency-count": 1 } },
    { vulnerabilities: {} },
    { warnings: null },
    ...[
      { ignore: ["RUSTSEC-2026-0346"] },
      { target_os: ["linux"] },
      { severity: "high" },
      { informational_warnings: [] },
    ].map((changes) => ({ settings: { ...cargo.settings, ...changes } })),
  ])
    assert.throws(() => checkCargoReport({ ...cargo, ...patch }, 0, 2), /Incomplete/);
  assert.throws(() => checkCargoReport(cargo, 1, 2), /unsuccessful/);
});

test("Rust vulnerabilities and warnings identify the exact affected crate", () => {
  const item = {
    advisory: { id: "RUSTSEC-2026-0346", title: "fixture" },
    package: { name: "rustls", version: "0.23.43" },
  };
  assert.throws(
    () =>
      checkCargoReport(
        { ...cargo, vulnerabilities: { found: true, count: 1, list: [item] } },
        1,
        2,
      ),
    /RUSTSEC-2026-0346 rustls@0.23.43/,
  );
  assert.throws(
    () => checkCargoReport({ ...cargo, warnings: { unsound: [item] } }, 0, 2),
    /RUSTSEC-2026-0346/,
  );
});

test("the packaged service SBOM must match the checked crate versions and checksums", () => {
  const checksum = "1".repeat(64);
  const component = {
    name: "rustls",
    version: "0.23.46",
    purl: "pkg:cargo/rustls@0.23.46",
    hashes: [{ alg: "SHA-256", content: checksum }],
  };
  const verify = (components) =>
    checkServiceSbom(
      {
        bomFormat: "CycloneDX",
        metadata: { component: { name: "pi-sandbox-service" } },
        components,
      },
      new Map([[component.purl, checksum]]),
    );
  verify([component]);
  assert.throws(() => verify([]), /Invalid/);
  for (const override of [
    { version: "0.23.43" },
    { hashes: [] },
    { purl: "pkg:cargo/unknown@1.0.0" },
  ])
    assert.throws(() => verify([{ ...component, ...override }]), /unaudited crate/);
});

test("client inventory checks bundled and copied npm packages without sending asset paths", () => {
  const library = {
    type: "library",
    name: "@scope/bundle",
    version: "1.2.3",
    purl: "pkg:npm/%40scope/bundle@1.2.3",
  };
  const copied = {
    type: "library",
    name: "marked",
    version: "18.3.0",
    purl: "pkg:npm/marked@18.3.0",
  };
  const sbom = {
    bomFormat: "CycloneDX",
    metadata: { component: { name: "pi-sandbox" } },
    components: [
      library,
      copied,
      { type: "file", name: "private/path" },
      { type: "library", "bom-ref": "extension:git", name: "git" },
    ],
  };
  assert.deepEqual(clientPackages(sbom), [library, copied]);
  for (const purl of [undefined, "pkg:npm/other@1.2.3"]) {
    assert.throws(
      () => clientPackages({ ...sbom, components: [copied, { ...library, purl }] }),
      /Invalid client SBOM/,
    );
  }
});

test("check every locked crate against crates.io even when cargo audit gives no yanked warnings", async () => {
  const entry = {
    source: "registry+https://github.com/rust-lang/crates.io-index",
    name: "syn",
    version: "2.0.119",
    checksum: "a".repeat(64),
  };
  const index = {
    name: "syn",
    vers: entry.version,
    cksum: entry.checksum,
    yanked: false,
  };
  const withdrawn = { ...entry, version: "2.0.118" };
  const findings = await checkCratesIndex([entry, withdrawn], async (url) => {
    assert.equal(url, "https://index.crates.io/3/s/syn");
    return new globalThis.Response(
      [index, { ...index, vers: withdrawn.version, yanked: true }]
        .map((item) => JSON.stringify(item))
        .join("\n"),
    );
  });
  assert.throws(() => checkFindings("example", findings), /yanked syn@2.0.118/);
  for (const change of [{ vers: "2.0.120" }, { cksum: "bad" }, { yanked: undefined }]) {
    await assert.rejects(checkCratesIndex([entry], json({ ...index, ...change })), /inconsistent/);
  }
  await assert.rejects(
    checkCratesIndex([entry], async () => new globalThis.Response("", { status: 503 })),
    /503/,
  );
});

async function temporaryRoot(t) {
  const directory = await mkdtemp(join(tmpdir(), "ps-advisory-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("patched Pi workspace, installer and packaged examples each get checked", async (t) => {
  const root = await temporaryRoot(t);
  const requests = [];
  for (const [path, name] of [
    [".", "workspace"],
    ["packages/coding-agent/install-lock", "installer"],
    ["packages/coding-agent/examples/extensions/example", "example"],
  ]) {
    const directory = join(root, path);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { ["node_modules/" + name]: { version: "1.0.0" } },
      }),
    );
  }
  await auditPiDependencies(root, async (_, options) => {
    const { semver, ...packages } = JSON.parse(options.body);
    assert.deepEqual(semver, ["7.8.5"]);
    requests.push(...Object.keys(packages));
    return globalThis.Response.json({ semver: [advisory] });
  });
  assert.deepEqual(requests, ["workspace", "installer", "example"]);
});

test("archive and macOS installer checks use the extracted client inventory", async (t) => {
  const root = await temporaryRoot(t);
  const payload = join(root, "payload/pi-sandbox");
  await mkdir(payload, { recursive: true });
  const pkg = {
    type: "library",
    name: "semver",
    version: "7.8.5",
    purl: "pkg:npm/semver@7.8.5",
  };
  await writeFile(
    join(payload, "sbom.cdx.json"),
    JSON.stringify({
      bomFormat: "CycloneDX",
      metadata: { component: { name: "pi-sandbox" } },
      components: [pkg],
    }),
  );
  for (const context of [
    { extractedRelease: root },
    { installer: { extractedPayload: payload } },
  ]) {
    await assert.rejects(
      auditClientSbom(context, json({ semver: [advisory] })),
      /unresolved advisories/,
    );
  }
});

test("the service audit reads crates from inside the packaged archive", async (t) => {
  const root = await temporaryRoot(t);
  const member = "pi-sandbox-service/payload/pi-sandbox-service";
  const path = join(root, member);
  await mkdir(path, { recursive: true });
  const crate = {
    purl: "pkg:cargo/syn@2.0.119",
    name: "syn",
    version: "2.0.119",
    hashes: [{ alg: "SHA-256", content: "f".repeat(64) }],
  };
  await writeFile(
    join(path, "sbom.cdx.json"),
    JSON.stringify({
      bomFormat: "CycloneDX",
      metadata: { component: { name: "pi-sandbox-service" } },
      components: [crate],
    }),
  );
  const archive = join(root, "service.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", root, member]);
  verifyServiceArchive(archive, new Map([[crate.purl, crate.hashes[0].content]]));
  assert.throws(() => verifyServiceArchive(archive, new Map()), /unaudited crate/);
});
