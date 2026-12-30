# Changelog

## Unreleased

### Fixed

- Check that only loopback is active or addressed in Linux local network tests,
  allowing inactive kernel tunnel devices. Keep the tool bundle fixture separate
  from its simulated writable workspace when temporary files live under `/work`.
  ([#73](https://github.com/kcosr/pi-sandbox/pull/73))

## 0.16.1 - 2026-12-26

### Fixed

- Build the client with Bun 1.4.5 or newer to include its
  [HTTP/3 security fix](https://github.com/oven-sh/bun/security/advisories/GHSA-p268-p2w7-qr8x).
  On Linux, verify that the selected Bubblewrap includes the fix for
  [CVE-2026-87766](https://github.com/containers/bubblewrap/security/advisories/GHSA-pxhw-h44j-8pfx).
  The default distribution uses the host's Bubblewrap.
  ([#72](https://github.com/kcosr/pi-sandbox/pull/72))
- Update the bundled `semver` dependency to 7.8.6 and patch Vite, Rolldown
  and related test tooling in the Sandbox and pinned Pi dependency trees.
  ([#72](https://github.com/kcosr/pi-sandbox/pull/72))
- Update the service's vendored TLS, JSON and asynchronous I/O dependencies.
  Rebuild both the client and daemon to pick up the fixes. Pi 1.11.0,
  policy schema 18 and the service protocol are unchanged.
  ([#72](https://github.com/kcosr/pi-sandbox/pull/72))

### Added

- Check current dependency advisories and packaged component inventories
  during release verification.
  ([#72](https://github.com/kcosr/pi-sandbox/pull/72))

## 0.16.0 - 2026-12-26

### Breaking changes

- Upgrade Pi to 1.11.0. Upgrade service-configured clients and the daemon
  together for the `pi-1.11.0` model schema. Policy schema 18 is unchanged.
  ([#70](https://github.com/kcosr/pi-sandbox/pull/70))
- The standalone sandbox 0.12.0, Git 0.5.0 and subagents 0.4.0 extensions
  require Pi 1.11.0.
  ([#70](https://github.com/kcosr/pi-sandbox/pull/70))

### Changed

- Keep MCP tools with incompatible parameter names out of model declarations.
  Code Mode can call them under the existing approval and audit policy.
  ([#70](https://github.com/kcosr/pi-sandbox/pull/70))
- Preserve literal leading `@` and Unicode spaces in file tool paths.
  ([#70](https://github.com/kcosr/pi-sandbox/pull/70))

## 0.15.1 - 2026-12-07

### Added

- Show Pi Sandbox's own user-facing `WHATS_NEW.md` for interactive startup
  "What's New" notices and `/changelog`, tracked by product version in
  `<agent-dir>/pi-sandbox/changelog.json`, and support `--whats-new FILE` in
  `build:release` / `verify:release` for organization-specific release notes.
  ([#68](https://github.com/kcosr/pi-sandbox/pull/68))

## 0.15.0 - 2026-12-06

### Breaking changes

- Advance main policy and service bootstrap to schema 18. Set
  `config_version = 18` and upgrade service clients and daemon together.
  ([#66](https://github.com/kcosr/pi-sandbox/pull/66))
- Upgrade pinned Pi and reusable extension targets to 1.8.0. Rebuild and upgrade
  service-configured clients and their configuration/audit service together:
  bootstrap and policy inspection now require model schema `pi-1.8.0`.
  Service API 1, rules 12 and audit records 7 are unchanged.
  ([#65](https://github.com/kcosr/pi-sandbox/pull/65))
- Restrict managed models to explicit `openai-completions` and `openai-responses`
  connections and administrative credentials. Remove `[model_auth]` from policies
  and unsupported API/OAuth entries from catalogs. Personal model login and
  native provider integrations are unsupported.
  ([#65](https://github.com/kcosr/pi-sandbox/pull/65))

### Added

- Support Pi OAuth for administrator-selected HTTP MCP servers, with `/mcp`
  sign-in and sign-out and managed `mcp login` and `mcp logout` commands.
  ([#66](https://github.com/kcosr/pi-sandbox/pull/66))
- Build a native macOS Installer package for service distributions, with a
  self-contained app bundle, Finder launch through the default `.command`
  handler, a CLI symlink, and an optional disk image.
  ([#64](https://github.com/kcosr/pi-sandbox/pull/64))
- Allow build-selected HTTPS configuration and audit URLs to use custom public
  paths behind a reverse proxy; direct daemon access retains `/v1/service`.
  Service diagnostics now display the full endpoint URL, including its path.
  ([#63](https://github.com/kcosr/pi-sandbox/pull/63))

### Changed

- Version the reusable sandbox extension as `0.11.0`, Git extension as `0.4.0`
  and subagent extension as `0.3.0`; all target Pi `1.8.0`.
  ([#67](https://github.com/kcosr/pi-sandbox/pull/67))
- Remove downstream native provider, cloud credential and model OAuth patches;
  retain the shared catalog and OpenAI-compatible credential/header boundary.
  Managed startup leaves legacy personal credentials untouched, and configured
  provider labels do not trigger native login-specific request behavior.
  ([#65](https://github.com/kcosr/pi-sandbox/pull/65))
- Incorporate upstream session and terminal fixes while retaining
  managed tool boundaries, streaming cache warming by default, and authoritative
  credential inspection. Support `--agent-dir` for user state and preserve
  the selected policy and workspace mode in terminal resume commands.
  ([#65](https://github.com/kcosr/pi-sandbox/pull/65))
- Support stateless MCP servers through the bounded managed connection path;
  tool requests requiring a resend fail until a fresh authorized invocation.
  ([#65](https://github.com/kcosr/pi-sandbox/pull/65))
- Clarify subagent guidance: continue independent work or end the turn while
  results arrive automatically, without sleeping or repeatedly checking status.
  Existing `waitForChildren` behavior is unchanged.
  ([#65](https://github.com/kcosr/pi-sandbox/pull/65))

## 0.14.0 - 2026-11-25

### Breaking changes

- Migrate main policy from schema 14 to 16: define workspace modes with explicit
  allowed/default choices, and move named-tool audit flags into `audit.tools`.
  Retained policies are not converted automatically; follow the
  [workspace migration](docs/installation.md#workspace-policy-migration).
  ([#58](https://github.com/kcosr/pi-sandbox/pull/58), [#59](https://github.com/kcosr/pi-sandbox/pull/59))
- Replace the per-user identity broker and audit collector with the separately
  installed configuration/audit service. Upgrade clients and service together for
  service API 1, rule version 12 and audit record schema 7; old protocols and units
  are unsupported. Remove policy `identity` and `audit.facility`, and configure
  the facility on the service listener. HTTPS rules select usernames only.
  ([#59](https://github.com/kcosr/pi-sandbox/pull/59))
- Migrate build distributions to schema 4 and explicitly select a `local` or
  `service` configuration source. Service builds use their compiled endpoint with
  no local fallback; local builds retain file configuration and require a compiled
  `audit_endpoint` when auditing is enabled. Per-account rules require the service
  configuration source. Compiled builds require Bun 1.4.4+.
  ([#59](https://github.com/kcosr/pi-sandbox/pull/59))
- Add `model_auth.personal_providers` to policy; use an empty list for managed-only
  credentials or explicitly admit personal logins. Move model key/header variables
  into `environment.pi`; ambient credentials and implicit cloud credential chains
  are no longer used. `!command` expressions and `--api-key` are rejected. Model
  catalogs must be strict JSON; user catalogs cannot add or override providers.
  ([#59](https://github.com/kcosr/pi-sandbox/pull/59))
- Confined host defaults now enable exports. Accounts overridden to `direct`
  need an administrator-authored exports-disabled mode and suitable allowed/default
  selection; account rules cannot disable exports.
  ([#60](https://github.com/kcosr/pi-sandbox/pull/60))
- Standalone subagents require explicit configuration. Close existing sessions
  before upgrading: ownership markers without process identity are no longer
  accepted. ([#54](https://github.com/kcosr/pi-sandbox/pull/54))

### Added

- Allow HTTPS-only configuration/audit services to run under an unprivileged
  account with account-owned protected inputs; Unix listeners remain root-only.
  ([#61](https://github.com/kcosr/pi-sandbox/pull/61))
- Allow user-directed sandbox saving with a writable CWD; enable exports in
  packaged Bubblewrap and Seatbelt host modes while retaining private scratch exclusion.
  ([#60](https://github.com/kcosr/pi-sandbox/pull/60))
- Add a concurrent Unix/HTTPS configuration and audit service, shared local/service
  configuration profiles, in-memory model catalogs and recoverable audit gates.
  ([#59](https://github.com/kcosr/pi-sandbox/pull/59))
- Add administrator-defined workspace modes, per-account mode access/defaults,
  CLI selection and listing with descriptions, and effective-mode diagnostics.
  ([#58](https://github.com/kcosr/pi-sandbox/pull/58))
- Add opt-in dialog forwarding for extended standalone subagents and runtime
  child-context discovery for inherited extensions.
  ([#57](https://github.com/kcosr/pi-sandbox/pull/57))
- Add optional sandbox-home Git clones on Linux Bubblewrap while preserving
  host-CWD cloning as the deployment default.
  ([#56](https://github.com/kcosr/pi-sandbox/pull/56))
- Add optional bounded subagent activity events for parent RPC clients and embedding
  applications, including completed messages, tool calls/results and task status.
  ([#54](https://github.com/kcosr/pi-sandbox/pull/54))

### Changed

- Version the reusable sandbox extension as `0.10.0`, Git extension as `0.3.0`
  and subagent extension as `0.2.0`; all retain Pi `1.5.0`.
  ([#62](https://github.com/kcosr/pi-sandbox/pull/62))
- Capture policy, environment and models once per application process. Restart
  the application to load administrative changes; session refreshes reuse the
  captured configuration. ([#59](https://github.com/kcosr/pi-sandbox/pull/59))

### Fixed

- Accept regular-file denials and skip missing paths at macOS Seatbelt startup.
  ([#61](https://github.com/kcosr/pi-sandbox/pull/61))
- Keep Seatbelt scratch free of probe files and export-reader cache artifacts.
  ([#60](https://github.com/kcosr/pi-sandbox/pull/60))
- Increase automatic subagent reports to 16 KiB with explicit truncation notices
  and cursor-based `inspect_agent` retrieval of saved final-answer text.
  ([#55](https://github.com/kcosr/pi-sandbox/pull/55))
- Recover stale subagent state ownership after process death or PID reuse.
  ([#54](https://github.com/kcosr/pi-sandbox/pull/54))

## 0.13.0 - 2026-11-07

### Breaking changes

- Upgrade the application and audit collector together for child provenance in
  audit wire 5 / record schema 6. Configuration remains schema 14; broker protocol
  and rule version remain 10. ([#52](https://github.com/kcosr/pi-sandbox/pull/52))

### Added

- Add opt-in standalone subagent completion that waits for delegated work and
  parent result incorporation, with queued-input wakeups, cancellation and
  explicit lifecycle errors. ([#52](https://github.com/kcosr/pi-sandbox/pull/52))
- Add optional SDK subagents with shared managed approvals, concurrent and total
  new-spawn limits, compact footer status, Markdown previews, RPC observation and
  the independent vanilla Pi subagent package version 0.1.0.
  ([#52](https://github.com/kcosr/pi-sandbox/pull/52))
- Add user optional-extension toggles, process-only CLI overrides and administrator
  guidance that follows active extension tools. ([#52](https://github.com/kcosr/pi-sandbox/pull/52))

### Fixed

- Resolve child state paths consistently through symlinked user-state directories
  so transcript resume and retention work with macOS temporary-directory aliases.
  ([#52](https://github.com/kcosr/pi-sandbox/pull/52))

## 0.12.0 - 2026-11-05

### Breaking changes

- Require configuration schema 14 with explicit `[exports].enabled`; upgrade the application and collector together for audit wire 4 and record schema 5. ([#48](https://github.com/kcosr/pi-sandbox/pull/48))
- Remove the unused typed-tool `awk` dependency and macOS `gawk` prerequisite; custom native bundles must remove `awk` and repin their inventories. ([#49](https://github.com/kcosr/pi-sandbox/pull/49))
- Pi 1.5 normalizes tool arguments with JSON Schema coercion, including numeric strings and scalar-to-array values; managed MCP approval and validation still apply to the exact dispatched request. ([#49](https://github.com/kcosr/pi-sandbox/pull/49))

### Added

- Add administrator-provided shared skill directories and optional packaged skill trees, preserving personal overrides and Pi filtering in schema 14. ([#50](https://github.com/kcosr/pi-sandbox/pull/50))
- Add an opt-in, user-only `/sandbox save` picker with themed menus to copy private sandbox files to a reviewed host destination with explicit replacement approval. ([#48](https://github.com/kcosr/pi-sandbox/pull/48))
- Offer to save sandbox files before interactive exit when private scratch contains files, keeping the session open if saving is cancelled or fails. ([#48](https://github.com/kcosr/pi-sandbox/pull/48))
- Tell the agent whether CWD is writable and direct scratch work into its tool home. ([#48](https://github.com/kcosr/pi-sandbox/pull/48))
- Show the first Bash classification failure in approval prompts to explain why automatic approval is unavailable. ([#47](https://github.com/kcosr/pi-sandbox/pull/47))
- Support `{ any_literal = true }` for Bash command-set option values while retaining exact value lists. ([#46](https://github.com/kcosr/pi-sandbox/pull/46))
- Allow Bash command sets to list basename and absolute-path alternatives with the same argument rule. ([#45](https://github.com/kcosr/pi-sandbox/pull/45))
- Support administrator `execution.command_path_prepend` for additional command directories, keeping bundled tools first and approval lookup aligned with execution. ([#45](https://github.com/kcosr/pi-sandbox/pull/45))

### Changed

- Version the reusable sandbox extension as `0.9.0` and Git extension as `0.2.0`; both require Pi `1.5.0`.
- Upgrade pinned Pi and both reusable extension targets to 1.5.0, retaining managed Code Mode limits and incorporating upstream streaming, session, summary and terminal fixes. ([#49](https://github.com/kcosr/pi-sandbox/pull/49))
- Cache repeated write-preview highlighting and use the active host's keybindings in expansion hints. ([#49](https://github.com/kcosr/pi-sandbox/pull/49))
- Allow repeated value-taking options in Bash command sets, validating each occurrence; duplicate zero-value flags still fall back to ordinary policy. ([#46](https://github.com/kcosr/pi-sandbox/pull/46))

### Fixed

- Fix macOS verification fixtures to use selected tool bundles, portable shell commands, and canonical temporary paths. ([#51](https://github.com/kcosr/pi-sandbox/pull/51))
- Preserve split UTF-8 characters when Bash stdout and stderr interleave, including user `!` commands. ([#49](https://github.com/kcosr/pi-sandbox/pull/49))
- Enforce grep match limits for single-file searches and filenames containing line-number-like text; report bounded capture truncation explicitly. ([#49](https://github.com/kcosr/pi-sandbox/pull/49))

## 0.11.0 - 2026-10-28

### Breaking changes

- Upgrade the application and audit collector together for audit wire 3 and record schema 4; main configuration schema 13 and identity broker protocol/rule version 10 are unchanged. ([#44](https://github.com/kcosr/pi-sandbox/pull/44))

### Added

- Allow administrator-defined Bash command shapes with exact flags, finite option values and operand counts; compose whole pipelines with existing read-only policies and record custom rule provenance separately. ([#44](https://github.com/kcosr/pi-sandbox/pull/44))

- Recognize literal double-quote escapes, `cd ~/...`, restricted sed range printing and integer sleep as known read-only Bash commands, preserving execution-context and redirection checks. ([#43](https://github.com/kcosr/pi-sandbox/pull/43))

## 0.10.0 - 2026-10-20

### Breaking changes

- Upgrade the application and identity broker together for protocol 10. Main configuration schema 13 and user/group rule version 10 are unchanged. ([#41](https://github.com/kcosr/pi-sandbox/pull/41))

### Added

- Load Pi-scoped environment values from separate files with `{ file = "/absolute/path" }` in main configuration and user/group rules, preserving file contents without macro expansion. ([#41](https://github.com/kcosr/pi-sandbox/pull/41))

## 0.9.0 - 2026-10-19

### Breaking changes

- Require identity broker protocol 9 and user/group rule version 10; upgrade the application and broker together, and update user/group rule files to `version = 10`. Main configuration schema 13 is unchanged. ([#39](https://github.com/kcosr/pi-sandbox/pull/39), [#40](https://github.com/kcosr/pi-sandbox/pull/40))

### Added

- Support administrator user/group MCP defaults and ordered tool approval rules while preserving global audit settings. ([#40](https://github.com/kcosr/pi-sandbox/pull/40))
- Allow administrator user/group rules to enable or disable globally defined MCP servers, combining matching grants with least restrictive wins. ([#39](https://github.com/kcosr/pi-sandbox/pull/39))

### Changed

- Make `build:release` build and package with integrity validation; keep behavioral suites and packaged-runtime checks in `verify:release`. ([#40](https://github.com/kcosr/pi-sandbox/pull/40))
- Clarify cross-platform execution diagrams, backend guarantees, diagnostics and installation guidance for Bubblewrap, Seatbelt and direct execution. ([#38](https://github.com/kcosr/pi-sandbox/pull/38))

### Fixed

- Disable both broker and audit dependencies in temporary packaged smoke configurations without changing shipped policy. ([#40](https://github.com/kcosr/pi-sandbox/pull/40))

## 0.8.0 - 2026-10-16

### Breaking changes

- Update managed configurations to version 13 and standalone sandbox configurations to version 6; remove obsolete process-lifetime settings. ([#30](https://github.com/kcosr/pi-sandbox/pull/30))
- Reject `BASHOPTS`, `CDPATH`, `GLOBIGNORE` and `IFS` in `environment.sandbox` and the Bubblewrap executor environment, matching Seatbelt. ([#34](https://github.com/kcosr/pi-sandbox/pull/34))
- Require explicit `filesystem.denied_paths` in managed policy and strict standalone Seatbelt configuration. ([#29](https://github.com/kcosr/pi-sandbox/pull/29))
- Remove smolvm execution, VM controllers and interactive VM terminals; managed Linux execution supports Bubblewrap or direct mode. ([#28](https://github.com/kcosr/pi-sandbox/pull/28))
- Release reusable sandbox extension 0.8.0 with a backend-neutral executor interface and no VM/controller exports. Embedding applications own external execution and cleanup. ([#28](https://github.com/kcosr/pi-sandbox/pull/28))

### Added

- Explain tool and user home directories in managed Bubblewrap and Seatbelt system-prompt context without changing execution environments or filesystem permissions. ([#35](https://github.com/kcosr/pi-sandbox/pull/35))
- Add an optional `[tools.bash.known_read_only]` policy, including broker rules and audit fields, so recognized read-only model Bash commands can use a more permissive approval policy than other Bash commands. Classification never changes execution. ([#34](https://github.com/kcosr/pi-sandbox/pull/34))
- Support macOS `{{machine_id}}` in administrator environment values and Seatbelt denied paths, including provider API keys through configured Pi environment variables. Resolve the hardware UUID only when requested; no authentication or device-attestation guarantee is implied. ([#32](https://github.com/kcosr/pi-sandbox/pull/32))
- Default macOS packages to Seatbelt execution with networking disabled, directory denials and read-only CWD support. Process cleanup is best effort; background survivors retain their original grants. ([#29](https://github.com/kcosr/pi-sandbox/pull/29))
- Add build-selected macOS tool bundles with pinned native inventories, packaged licenses, relocatable paths and no runtime tool-directory override. ([#29](https://github.com/kcosr/pi-sandbox/pull/29))
- Support `bearer_token_from_env` for HTTP MCP credentials, adding the Bearer prefix to a raw environment token. ([#31](https://github.com/kcosr/pi-sandbox/pull/31))

### Changed

- Upgrade managed and standalone Pi integration to 1.3.0, preserving sandbox policies, disabled sharing and configured-only model catalogs. ([#36](https://github.com/kcosr/pi-sandbox/pull/36))

- Upgrade managed and standalone Pi integration to 1.2.0, preserving configured-only models, MCP approvals and bounded Code Mode execution. ([#33](https://github.com/kcosr/pi-sandbox/pull/33))
- Follow Pi's parallel scheduling across backends, isolate command cancellation from peers, and replace implicit timeouts with an optional administrator maximum. ([#30](https://github.com/kcosr/pi-sandbox/pull/30))

### Fixed

- Format numeric-string and null read ranges using Pi's renderer while preserving full paths and tool-home labels. ([#36](https://github.com/kcosr/pi-sandbox/pull/36))

- Preserve full paths in sandbox tool cards and label explicit `~` paths as tool-home paths instead of abbreviating them against Pi's host home. ([#35](https://github.com/kcosr/pi-sandbox/pull/35))
- Exclude stock Pi tool implementations from managed sessions so tool selection and MCP catalog refresh cannot restore policy-disabled tools. ([#33](https://github.com/kcosr/pi-sandbox/pull/33))

## 0.7.0 - 2026-10-10

### Breaking changes

- Require standalone sandbox configuration version 4 without tool policies; approvals remain managed-only. ([#21](https://github.com/kcosr/pi-sandbox/pull/21))

### Added

- Add host-controlled interactive OCI terminals with scoped client cleanup and clean retention of edited originals. ([#22](https://github.com/kcosr/pi-sandbox/pull/22))
- Add standalone Git cloning and independently installable sandbox tools while preserving managed approvals and audit. ([#21](https://github.com/kcosr/pi-sandbox/pull/21))
- Run smolvm tools concurrently with bounded admission, coordinated VM cleanup and Pi-compatible output draining. ([#20](https://github.com/kcosr/pi-sandbox/pull/20))
- Run Bubblewrap tools concurrently with sandbox process lifetime, preserving coordinated cancellation and cleanup. ([#19](https://github.com/kcosr/pi-sandbox/pull/19))

### Changed

- Clarify source-only installation, backend selection, and reusable extension documentation. ([#23](https://github.com/kcosr/pi-sandbox/pull/23))
- Add an explicit required Linux smolvm release lane covering managed, standalone, OCI, and interactive terminal checks. ([#23](https://github.com/kcosr/pi-sandbox/pull/23))

### Fixed

- Update four development dependency resolutions to address denial-of-service advisories in lint/test tooling. ([#23](https://github.com/kcosr/pi-sandbox/pull/23))
- Retire OCI families when terminal opening detects a lost VM identity, and report each terminal cleanup failure once. ([#22](https://github.com/kcosr/pi-sandbox/pull/22))

## 0.6.0 - 2026-10-10

### Breaking changes

- Require managed configuration schema 11. Update older configurations to the current packaged examples; the schema 9 and 10 changes introduced during development are included in schema 11. ([#11](https://github.com/kcosr/pi-sandbox/pull/11), [#13](https://github.com/kcosr/pi-sandbox/pull/13), [#17](https://github.com/kcosr/pi-sandbox/pull/17))
- Require `[sessions].retention_days` (`365` in packaged defaults; `0` disables cleanup). ([#10](https://github.com/kcosr/pi-sandbox/pull/10))

### Added

- Add independent product release versioning, a combined Pi/Pi Sandbox CLI and TUI version display, and a documented source-only release process. ([#18](https://github.com/kcosr/pi-sandbox/pull/18))
- Add Linux smolvm 1.25.4 execution to managed and ordinary Pi, with reusable OCI branching/attachments and documented manual crash recovery. ([#17](https://github.com/kcosr/pi-sandbox/pull/17))
- Add Bubblewrap-local networking and configurable background-process lifetime. ([#15](https://github.com/kcosr/pi-sandbox/pull/15))
- Add managed HTTP/stdio MCP and optional code mode with nested tool permissions and tool-selection guidance. ([#13](https://github.com/kcosr/pi-sandbox/pull/13))
- Support `{{username}}` and `{{uid}}` in configured paths and environment values. ([#13](https://github.com/kcosr/pi-sandbox/pull/13))
- Expand `~` in exclusions and scoped environment values. ([#11](https://github.com/kcosr/pi-sandbox/pull/11))
- Support individual file exclusions alongside directory masks. ([#10](https://github.com/kcosr/pi-sandbox/pull/10))
- Clean up old saved sessions before startup, using configurable retention and last-use timestamps. ([#10](https://github.com/kcosr/pi-sandbox/pull/10))

### Changed

- Extract reusable sandbox tools, permissions and execution into a standard Pi extension package, shared with the managed build. ([#16](https://github.com/kcosr/pi-sandbox/pull/16))
- Upgrade Pi to 1.1.0; support additive tool selection within TOML policy and disable project `.env` autoload. ([#14](https://github.com/kcosr/pi-sandbox/pull/14))
- Skip missing hidden paths at startup. ([#12](https://github.com/kcosr/pi-sandbox/pull/12))

### Fixed

- Close a Unix datagram socket-pair bypass in isolated Bubblewrap networking. ([#15](https://github.com/kcosr/pi-sandbox/pull/15))
- Report failed write/edit replacements and clean up temporary files. ([#13](https://github.com/kcosr/pi-sandbox/pull/13))
