# Versions and releases

Pi Sandbox uses its own semantic version, independent of the pinned Pi release
and the reusable extension packages:

| Component                   | Authoritative version source                |
| --------------------------- | ------------------------------------------- |
| Pi Sandbox product          | Root `package.json` and `package-lock.json` |
| Upstream Pi                 | `pi-source.lock.json`                       |
| Reusable sandbox extension  | `packages/sandbox-extension/package.json`   |
| Reusable Git extension      | `packages/git-extension/package.json`       |
| Reusable subagent extension | `packages/subagents-extension/package.json` |

Product tags use `v<product-version>`, for example `v0.16.1`. During the `0.x`
series, new features and breaking changes increment the minor version; fixes
increment the patch version. Document configuration changes and required
administrator action in `CHANGELOG.md`. An upstream upgrade does not make the
product adopt Pi's version number. Bump the reusable extension separately when
its published contents change.

## Application display

The managed application's `--version` output and TUI header combine the two
application versions:

| Build                                            | Example display                       |
| ------------------------------------------------ | ------------------------------------- |
| Clean checkout at `v0.16.1` tag                  | `1.11.0+ps.0.16.1`                    |
| Untagged Git checkout                            | `1.11.0+ps.0.16.1.dev.gabcdef0`       |
| Modified Git checkout                            | `1.11.0+ps.0.16.1.dev.gabcdef0.dirty` |
| Source execution or a build without Git metadata | `1.11.0+ps.0.16.1.dev.source`         |

Only a clean checkout at `v0.16.1` produces the release display for product
version `0.16.1`, pinned to Pi `1.11.0`. Build identity is embedded at build time;
launching the application does not query Git. The combined value is a display identifier,
not the product's release number. Use the product version and tag for release
ordering; SemVer build metadata does not affect precedence.

Development builds keep Pi's internal version `1.11.0` for upstream update
comparisons. Managed interactive sessions display Pi Sandbox's own user-facing
`WHATS_NEW.md` (packaged alongside the executable instead of upstream Pi's
`CHANGELOG.md`) for startup "What's New" notices and `/changelog`, tracking the
last seen product version in `<agent-dir>/pi-sandbox/changelog.json` without
modifying Pi's `lastChangelogVersion` in `settings.json`. Ordinary Pi using the
reusable extension keeps its own version display and changelog.

## Release procedure

Group release entries under `Breaking changes`, `Added`, `Changed`, and `Fixed`,
omitting empty sections. Put required administrator actions first under
`Breaking changes`, including the current configuration schema. Keep an
`Unreleased` section above dated releases and retain PR links.

1. Update the root package version and corresponding lockfile entries. Move
   the completed `CHANGELOG.md` entries from `Unreleased` into a dated section
   for that version, retaining PR links and noting configuration changes.
   Leave an `Unreleased` section for subsequent work. Add a matching dated
   user-facing section to `WHATS_NEW.md` for interactive "What's New" and
   `/changelog` notes.
2. Run `npm run verify:release` on the release candidate, including Linux
   qualification for the service. Follow the [testing instructions](testing.md#verification-sequence)
   for each platform. Require a successful [dependency advisory check](testing.md#dependency-advisories)
   before tagging. Check the embedded Bun release and each selected native
   tool against upstream advisories, including the distribution's Bubblewrap
   security updates. Record the scan date, RustSec revision, any reviewed
   exceptions, exact source commit, extension versions, payload checksums and
   check outcomes. Resolve new findings or an unavailable scanner before
   proceeding. Repeat verification if the candidate tree changes.
3. Review and merge the release changes. Create the matching product tag on
   the final merged commit, then push that tag.
4. Publish a GitHub release for that tag using the changelog section as its
   notes. Releases are source-only: upload no application or extension
   binaries. GitHub's automatically generated source archives remain available.
5. If deployment artifacts are needed separately, build them from a clean
   checkout of that final tag using [installation and operation](installation.md).
   Inspect their version, source identity, platform, layout and checksums before
   handing them off. Do not reuse an archive built before the final release
   commit or tag.

`npm run build:application` can build downloaded sources without Git metadata;
those builds carry the `dev.source` display. The full `npm run build:release`
builder requires a Git checkout to record source provenance. Use a clean
checkout of the final tag for deployment archives and the release display.

`build:release` compiles, packages, and verifies artifact integrity without test
suites. `verify:release` performs those same steps with the complete behavioral
qualification gates and current advisory checks. Neither changes version stamping: a clean untagged commit
has `.dev.g<sha>`, while local source modifications add `.dirty`. Building clean
main does not make it a tagged release. Run the applicable verification before
publishing; inspect final-tag artifacts before distribution.
