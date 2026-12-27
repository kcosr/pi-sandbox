import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "@iarna/toml";
import semver from "semver";
import exceptions from "./advisory-exceptions.json" with { type: "json" };

const registry = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk";
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Exceptions live in source control. A finding in a different dependency version
// must be reviewed again, even when the advisory ID is unchanged.
export function checkFindings(label, findings, policy = exceptions, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  for (const rule of policy) {
    if (
      !rule.id ||
      !rule.name ||
      !semver.valid(rule.version) ||
      typeof rule.reason !== "string" ||
      !rule.reason.trim() ||
      !/^\d{4}-\d\d-\d\d$/u.test(rule.expires) ||
      new Date(rule.expires).toISOString().slice(0, 10) !== rule.expires ||
      rule.expires <= today
    )
      throw new Error(`Invalid or expired advisory exception for ${rule.id}`);
  }
  const blocked = [];
  for (const { id, name, version, detail } of findings) {
    const exception = policy.find(
      (rule) => rule.id === id && rule.name === name && rule.version === version,
    );
    const summary = `${id} ${name}@${version} ${detail}`;
    if (exception)
      console.warn(
        `${label} exception until ${exception.expires}: ${summary} — ${exception.reason}`,
      );
    else blocked.push(summary);
  }
  if (blocked.length) throw new Error(`${label} unresolved advisories:\n${blocked.join("\n")}`);
}

export function npmLockPackages(lock) {
  if (lock.lockfileVersion !== 3 || !isObject(lock.packages))
    throw new Error("Invalid npm lockfile");
  const packages = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    // Exclude local workspace manifests and their links. Include nested,
    // optional, platform-specific and development packages on every host.
    if (entry.link || !path.includes("node_modules/")) continue;
    packages.push({
      name: entry.name ?? path.split("node_modules/").at(-1),
      version: entry.version,
    });
  }
  return packages;
}

export async function auditNpm(label, packages, request = globalThis.fetch) {
  const versions = new Map();
  for (const { name, version } of packages) {
    if (typeof name !== "string" || !name || !semver.valid(version))
      throw new Error(`${label} invalid package ${name}@${version}`);
    if (!versions.has(name)) versions.set(name, new Set());
    versions.get(name).add(version);
  }
  if (!versions.size) throw new Error(`${label} has no npm packages`);
  const body = Object.fromEntries(Array.from(versions, ([name, values]) => [name, [...values]]));
  console.log(`Checking ${label} against npm (${versions.size} packages)`);
  const response = await request(registry, {
    method: "POST",
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(30000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`npm advisory lookup failed with HTTP ${response.status}`);
  const report = await response.json();
  if (!isObject(report)) throw new Error("Invalid npm advisory report");
  const findings = [];
  for (const [name, advisories] of Object.entries(report)) {
    if (!versions.has(name) || !Array.isArray(advisories))
      throw new Error(`Invalid npm advisory response for ${name}`);
    for (const advisory of advisories) {
      const id = advisory.url?.match(/^https:\/\/github\.com\/advisories\/(GHSA-[\w-]+)$/u)?.[1];
      const range = advisory.vulnerable_versions;
      if (!id || typeof range !== "string" || !range || !semver.validRange(range))
        throw new Error(`Invalid npm advisory for ${name}`);
      for (const version of versions.get(name)) {
        if (semver.satisfies(version, range, { includePrerelease: true })) {
          findings.push({ id, name, version, detail: `${advisory.severity} ${advisory.url}` });
        }
      }
    }
  }
  checkFindings(label, findings);
}

export async function auditNpmLock(label, root) {
  await auditNpm(label, npmLockPackages(await readJson(join(root, "package-lock.json"))));
}

export function checkCargoReport(report, status, count) {
  const { database, lockfile, settings, vulnerabilities, warnings } = report;
  if (
    !database?.["last-commit"] ||
    !(database["advisory-count"] > 0) ||
    lockfile?.["dependency-count"] !== count ||
    settings?.ignore?.length !== 0 ||
    settings.target_arch?.length !== 0 ||
    settings.target_os?.length !== 0 ||
    settings.severity !== null ||
    !["unmaintained", "unsound", "notice"].every((kind) =>
      settings.informational_warnings?.includes(kind),
    ) ||
    !Array.isArray(vulnerabilities?.list) ||
    vulnerabilities.count !== vulnerabilities.list.length ||
    vulnerabilities.found !== Boolean(vulnerabilities.count) ||
    status !== (vulnerabilities.found ? 1 : 0) ||
    !isObject(warnings)
  )
    throw new Error("Incomplete, filtered or unsuccessful cargo audit report");
  console.log(`Checked ${count} Rust packages against RustSec ${database["last-commit"]}`);
  const findings = [...vulnerabilities.list, ...Object.values(warnings).flat()].map((item) => {
    const id = item.kind === "yanked" ? "yanked" : item.advisory?.id;
    if (!id || !item.package?.name || !semver.valid(item.package.version))
      throw new Error("Invalid RustSec finding");
    return {
      id,
      name: item.package.name,
      version: item.package.version,
      detail: item.advisory?.title ?? "withdrawn crate",
    };
  });
  checkFindings("service/Cargo.lock", findings);
}

export async function auditService(root) {
  const file = join(root, "service/Cargo.lock");
  const lock = parseToml(await readFile(file, "utf8"));
  console.log("Checking service/Cargo.lock with cargo audit");
  // An unreachable feed must not silently reuse a previous release's database.
  const directory = await mkdtemp(join(tmpdir(), "pi-sandbox-advisories-"));
  let result;
  try {
    result = spawnSync(
      "cargo",
      [
        "audit",
        "--json",
        "--file",
        file,
        "--db",
        join(directory, "database"),
        "--url",
        "https://github.com/RustSec/advisory-db.git",
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 120000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  if (result.error) throw result.error;
  if (result.stderr) process.stderr.write(result.stderr);
  if (!result.stdout) throw new Error("cargo audit failed to produce a report");
  checkCargoReport(JSON.parse(result.stdout), result.status, lock.package.length);
  return new Map(
    lock.package
      .filter((p) => p.source)
      .map((p) => [`pkg:cargo/${p.name}@${p.version}`, p.checksum]),
  );
}

function inventory(sbom, product) {
  if (
    sbom.bomFormat !== "CycloneDX" ||
    sbom.metadata?.component?.name !== product ||
    !Array.isArray(sbom.components) ||
    !sbom.components.length
  )
    throw new Error(`Invalid ${product} SBOM`);
  return sbom.components;
}

export function clientPackages(sbom) {
  return inventory(sbom, "pi-sandbox").filter((item) => {
    if (!item.purl && (item.type !== "library" || item["bom-ref"]?.startsWith("extension:")))
      return false;
    if (item.purl !== `pkg:npm/${item.name.replace("@", "%40")}@${item.version}`)
      throw new Error(`Invalid client SBOM package: ${item.name}`);
    return true;
  });
}

export async function auditClientSbom({ installer, extractedRelease }) {
  const payload = installer?.extractedPayload ?? join(extractedRelease, "payload/pi-sandbox");
  const packages = clientPackages(await readJson(join(payload, "sbom.cdx.json")));
  await auditNpm("packaged client SBOM", packages);
}

export function checkServiceSbom(sbom, audited) {
  const crates = inventory(sbom, "pi-sandbox-service");
  for (const item of crates) {
    const expected = audited.get(item.purl);
    if (
      !expected ||
      item.purl !== `pkg:cargo/${item.name}@${item.version}` ||
      !item.hashes?.some((h) => h.alg === "SHA-256" && h.content === expected)
    )
      throw new Error(`Service SBOM has an unaudited crate: ${item.purl}`);
  }
  console.log(`Verified ${crates.length} packaged service crates against audited Cargo.lock`);
}

export function verifyServiceArchive(archive, audited) {
  const bytes = execFileSync("tar", [
    "-xOzf",
    archive,
    "pi-sandbox-service/payload/pi-sandbox-service/sbom.cdx.json",
  ]);
  checkServiceSbom(JSON.parse(bytes), audited);
}
