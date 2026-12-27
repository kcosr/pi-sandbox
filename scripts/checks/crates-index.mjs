// cargo-audit can return success when its optional yanked check could not
// reach the index. Require a matching, current crates.io record ourselves.
function indexPath(name) {
  if (!/^[a-zA-Z0-9_-]+$/u.test(name)) throw new Error("Invalid crate name");
  const key = name.toLowerCase();
  if (key.length <= 2) return `${key.length}/${key}`;
  if (key.length === 3) return `3/${key[0]}/${key}`;
  return `${key.slice(0, 2)}/${key.slice(2, 4)}/${key}`;
}

export async function checkCratesIndex(crates, request = globalThis.fetch) {
  const byName = new Map();
  for (const pkg of crates) {
    if (pkg.source !== "registry+https://github.com/rust-lang/crates.io-index")
      throw new Error(`Unsupported registry for ${pkg.name}`);
    if (!byName.has(pkg.name)) byName.set(pkg.name, []);
    byName.get(pkg.name).push(pkg);
  }
  const findings = [];
  const names = [...byName.keys()];
  if (!names.length) throw new Error("Empty crates.io inventory");
  console.log(`Checking ${crates.length} locked versions against the crates.io index`);
  // Bound concurrent downloads and read each crate's index only once.
  for (let i = 0; i < names.length; i += 6) {
    await Promise.all(
      names.slice(i, i + 6).map(async (name) => {
        const response = await request(`https://index.crates.io/${indexPath(name)}`, {
          redirect: "error",
          signal: globalThis.AbortSignal.timeout(30000),
        });
        if (response.status !== 200)
          throw new Error(`crates.io lookup failed for ${name}: HTTP ${response.status}`);
        const lines = (await response.text()).trim().split("\n");
        const entries = lines.map((line) => JSON.parse(line));
        for (const { version, checksum } of byName.get(name)) {
          const entry = entries.find((item) => item.name === name && item.vers === version);
          if (typeof entry?.yanked !== "boolean" || !checksum || entry.cksum !== checksum)
            throw new Error(`Missing or inconsistent crates.io record for ${name}@${version}`);
          if (entry.yanked)
            findings.push({
              id: "yanked",
              name,
              version,
              detail: "withdrawn crate",
            });
        }
      }),
    );
  }
  return findings;
}
