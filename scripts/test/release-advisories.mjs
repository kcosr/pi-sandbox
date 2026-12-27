import assert from "node:assert/strict";
import { test } from "node:test";
import {
  auditNpm,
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
      "node_modules/@scope/workspace": { link: true, resolved: "packages/workspace" },
      "node_modules/semver": { version: "7.8.6" },
      "node_modules/tool/node_modules/semver": { version: "7.8.5", dev: true },
      "node_modules/other/node_modules/alias": { name: "semver", version: "7.8.5" },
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
  await auditNpm("Sandbox", packages, json({}));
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
  const finding = { id: "GHSA-rfgr-cjwv-66j6", name: "semver", version: "7.8.5", detail: "test" };
  const exception = { ...finding, reason: "test fixture", expires: "2026-12-02" };
  const check = (override) =>
    checkFindings("fixture", [finding], [{ ...exception, ...override }], new Date("2026-12-01"));
  check({});
  for (const other of [{ id: "another" }, { name: "*" }, { version: "7.8.4" }])
    assert.throws(() => check(other), /unresolved/);
  for (const invalid of [
    { reason: " " },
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
  assert.throws(
    () =>
      checkCargoReport(
        { ...cargo, warnings: { yanked: [{ kind: "yanked", package: item.package }] } },
        0,
        2,
      ),
    /yanked rustls/,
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
