# Pi integration and upgrade contract

This document is the authoritative behavioral contract for integrating Pi into
Pi Sandbox. Patch files describe how the contract is implemented against one
pinned release; this specification governs when an upstream upgrade requires
those patches to be reimplemented.

## Source pin

`pi-source.lock.json` records the only admitted upstream source:

| Field                  | Pinned value                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Version                | `1.11.0`                                                                                 |
| Tag                    | `v1.11.0`                                                                                |
| Commit                 | `968e93846beaa5c881d32ed95dd8b7be072e323f`                                               |
| Source archive         | `https://github.com/earendil-works/pi/releases/download/v1.11.0/pi-1.11.0-source.tar.gz` |
| Source archive SHA-256 | `74f2987a961c9ae631f22d1d739eecad8f3091da66e6aee44eb96e3c8ce09374`                       |

The build may download that archive or accept the identical archive from a
local path. It must verify the SHA-256 digest before extraction. It extracts Pi
into temporary or ignored build storage and applies the ordered patch series
from `patches/pi`. Neither the upstream archive nor an extracted Pi worktree is
committed to this repository or distributed to installed hosts.

Moving any pinned field is an explicit Pi upgrade. A moving branch, version
range, package-manager resolution, target-host download, or unverified source
tree is not allowed. The integration targets the pinned Pi 1.x release only; it does not retain
pre-1.0 API or launch compatibility paths.

## Product boundary

The managed application's `--version` output and TUI header display the pinned
Pi version followed by the product identity (`<pi-version>+ps.<product-version>`).
Untagged Git builds append
`.dev.g<short-sha>` and modified builds append `.dirty`; source execution or
application builds without Git metadata use `.dev.source`. The full release
builder requires Git metadata for source provenance. Compute and embed Git
identity at build time, never during operational startup. Preserve Pi's internal
`VERSION` and upstream update comparisons while allowing managed interactive
sessions to supply Pi Sandbox's own `WHATS_NEW.md` changelog provider through
`MainOptions.changelog` (tracked by product version under `<agent-dir>/pi-sandbox/changelog.json`
without modifying Pi's `lastChangelogVersion`). Product package and
release versions remain independent from upstream and extension package
versions; see [versions and releases](../docs/releases.md).

The release contains one prebuilt Bun application named `pi-sandbox`, built with
Bun 1.4.5 or newer for the embedded HTTP/3 fix and isolated explicit CA trust.
Compiled tests must cover public/custom roots under hostile startup CA settings.
The Pi Sandbox extension remains a separately maintained source module but is imported
by the private entry point and compiled into that executable. The extension is
not an adjacent runtime JavaScript file and is not loaded through user-facing
extension discovery.

The private entry point calls Pi's exported `main()` API and supplies the Pi
Sandbox factory through the inline extension-factory option. It must:

- always load exactly the Pi Sandbox extension;
- omit Pi's built-in extension factories;
- disable and reject user/project extension discovery and explicit extension
  arguments;
- disable automatic built-in MCP, codemode, tool-search, and llama factories and
  reject the MCP management CLI; only the forced factory may compose the
  exported MCP/code-mode factories under administrator policy;
- exclude all Pi built-in tool definitions from managed sessions, so tool
  selections, registry refreshes, and session recreation cannot restore them;
- reject Pi package install, remove, update, and configuration commands that
  could introduce executable code;
- admit managed host environment values only through the selected compiled
  extension's versioned declaration, never through Pi extension discovery;
- force offline startup, suppressing install telemetry, automatic update checks
  and bug-report uploads; administrator-configured model and MCP connections
  remain available;
- disable external session sharing through `/share` for every destination, omit
  it from command discovery and CLI help (including `PI_SHARE_VIEWER_URL`), omit
  its destination picker from `/settings`, and retain local `/export`;
- preserve skills, options that disable skills, and options that narrow the
  visible tool catalog; and
- fail closed before interactive startup if managed initialization fails.

No Bubblewrap, approval, tool, argument-filtering, configuration, or installer
policy belongs throughout upstream Pi. Those behaviors remain in Pi Sandbox
modules. The Pi patch series exposes only the generic integration seams that
the private entry point requires.

## Administrative configuration and models

Distribution schema 4 requires a per-platform strict `configuration` union:
service plus a fixed endpoint, or local plus `config_dir`, `allow_config_override`
and optional `audit_endpoint`. Service builds reject local source fields and
`--config`; local builds never query remote policy/account overrides. Only a
local descriptor with a true override flag admits a leading `--config FILE` or
`--config=FILE`. Consume it before Pi, reject missing/repeated/misplaced options,
and never fall back after an invalid selection. No runtime source switch exists.

A service bootstrap returns authored policy, joined overrides, resolved scoped
environment and a parsed models object. Local loading reads schema-18 TOML and its
absolute `models_file` as the invoking user, resolves effective main references,
and supplies an empty override. Shared validators select one complete workspace
mode, apply account policy once, expand account values and build one immutable
runtime snapshot. Diagnostic source/origin information must be truthful; do not
invent local paths for a service response.

The managed Pi runtime receives an object catalog and captured Pi environment.
It must retain the snapshot for refresh, session replacement and managed children,
without temporary model/config files, source rereads, built-in catalog repair,
personal `models.json`, persistent model cache or downloaded OpenRouter models.
Malformed/schema-invalid catalogs, command expressions and unsupported APIs fail
before model/MCP/executor effects. `$schema` is editor metadata only. Every
configured model must select `openai-completions` or `openai-responses` and an
explicit base URL, directly or through its provider. Native provider IDs must not
inherit built-in models, authentication, metadata or routing. Custom model-ID CLI
behavior within configured providers remains native Pi; provider services enforce
model-ID access limits.

Model auth uses only the captured administrative environment for keys and headers.
Reject CLI/SDK/runtime key and auth-env overrides and authored `!command`
expressions. Missing key/header variables have provider/model-local availability
semantics, without ambient repair. Validate provider headers in `checkAuth` and
model/override headers in all typed availability views. Resolved bytes are opaque.
Unauthenticated compatible endpoints may use an explicitly configured dummy key.

Main schema 18 rejects `model_auth`. No managed model operation reads or writes
personal `auth.json`; native model login/logout and authored OAuth are rejected.
The credential store is empty and immutable. Native credential inspection uses the
same administrative factory and cannot select a personal identity. Native auth
login must reject before prompts, file writes or MCP configuration. Unsupported
provider implementations remain upstream-owned; do not patch their internal
OAuth, cloud credentials or SDK behavior. The separate MCP and configuration/audit
service authentication contracts are unchanged.
See [models](../docs/models.md) and [managed service](../docs/managed-service.md)
for the maintained operational contract.

## Workspace mode resolution

Managed main schema 18 requires workspace definitions, a nonempty allowed list
and an allowed default. Every operational launch selects one defined mode.
Preserve the prefix `[--config FILE] [--workspace-mode NAME] [Pi arguments...]`;
accept the selector's equals form, reject duplicates/misplacement and consume it
before Pi. Both prefix scans respect the pinned Pi unconditional value-option
table and a real end-of-options marker. Pi's `--mode rpc` remains independent;
optional-extension switches keep their ordinary positions. Reject selectors
combined with metadata/installation or private worker/export-reader operations.
Exact `--version` remains independent of configuration, identity and CWD.

Authoring permits partial common values only for CWD writability, exports and
Bash/write/edit invocation policies. Compose every main-defined mode, including
disallowed ones, before any runtime consumer receives configuration. Validate
all authored entries, required effective fields, cross-table constraints and
current-platform compatibility before account resolution. Offline local/backend
validation checks all modes on the current platform without resolving account
selection or secret files. The shared authored backend remains the backend-query
result. Main source is bounded to 1 MiB before parsing, including bounded reads.

Modes may override only filesystem.cwd_writable, exports.enabled and complete
Bash/write/edit invocation entries. Omitted Bash class or command sets in a
replacement are removed. Each mode may have an optional bounded single-line
description (256 UTF-8 bytes, no control/format or line/paragraph separator
characters); it is main-only display metadata. No inter-mode inheritance,
general profiles, user/project definitions or mode-less bypass is admitted.

Resolve service account workspace allowed/default metadata first. Union matching
explicit allowed lists, preserving omitted versus empty; reject duplicate names
within a file and require canonical distinct wire lists. Explicit defaults must
agree, and the effective default must be defined and allowed even with a CLI
selection. Validate matching names against own properties of the main inventory.
Then select one complete mode, apply remaining account policy once and recheck
effective platform/policy constraints. Account/macros, main secret references,
actual CWD/trusted paths and executors resolve only for that selected policy.

Named-tool audit moves to exhaustive common audit.tools, covering the exact
configured subject inventory even for disabled/user-hidden tools and when global
audit is false. Reject old inline tool audit; attach the map's choices to runtime
ToolPolicy without changing audit service protocol 1/record 7. MCP audit stays in server rules.
Command-set IDs reused across common/mode entries must have identical normalized
definitions within one snapshot. Records still omit mode/configuration identity.

`--list-workspace-modes` is a standalone managed operation after optional
--config. It validates main policy/platform and authenticated access/defaults,
prints only permitted names/descriptions with the effective default marker,
and starts no model, session, MCP or executor. It performs no application-side
environment-file, account-macro or runtime CWD resolution. Service builds use
`policy_inspect`, which also reads no catalog or secret file; local builds use
source-only loading. Reject other selectors, Pi arguments,
metadata/private operations and duplicate listing flags. Keep the operational
root guard. Help describes selection and listing; no new Pi patch is required.

Keep mode selection and final policy fixed across conversation replacement,
reload, executor recreation and managed children. A new process resolves current
policy anew. `/sandbox` reports mode, CLI/default source, optional description,
final CWD access and terminal-only export state; mounts/policy reflect final
account overrides. Add no automatic output or mode labels to model prompts.

## User state

Pi's normal `PI_CODING_AGENT_DIR` environment variable remains supported. It
selects user state, including sessions, settings, skills, themes, logs and caches.
Managed model authentication does not consume personal credentials in that directory.
User-state selection must not affect:

- the build-selected source, endpoint or local policy path;
- the captured administrative catalog;
- inclusion of Pi's internal model catalog;
- extension loading; or
- tool implementations.

The administrator controls all provider/model definitions, credentials, environment
and routing. Personal model login is unavailable; user-state selection cannot
change that authority.

The main configuration expands bare `~` and a leading `~/` in main-policy hidden paths and
configured scoped environment string values, including user/group values after the
account merge. Resolve the invoking effective user's home from the OS account
database once at operational startup, before applying any configured environment
or constructing executors. Ambient or configured `HOME` and CWD must not affect
this resolution. Preserve nonmatching environment strings literally and recheck
expanded bounds and hidden-path restrictions. Offline installation validation must not
expand against the installer's account. This behavior belongs to Pi Sandbox,
not the upstream Pi patch series; it does not extend to model/configuration/
installation paths, arbitrary extension settings, inherited environment, or
compiled fixed extension values.

The main configuration requires `[sessions].retention_days`, an integer
from `0` through `36500`, defaulted to `365` in packaged TOML. User/group rules
cannot override it. Zero disables both cleanup and last-use timestamp updates.
Otherwise, use session-file modification time as the retention clock, refreshing
the selected session at operational startup and each logical session activation
or resume, even when no message is appended.

Before starting an interface, Pi Sandbox awaits a best-effort sweep when the
selected storage root has not been checked within 24 hours or retention policy
has changed. Default storage is the agent directory's `sessions` tree with one
workspace-directory level; explicit custom session storage is flat. Never
perform an arbitrary recursive scan or load transcript bodies. Only expired
regular `.jsonl` files are opened, with at most 4096 bytes read to validate a
complete first-line Pi session header. Skip malformed or oversized headers,
symlink paths within the store, and the currently selected session. Recheck
identity and age before deletion; tolerate deletion races and other failures.

Scheduling records live under the selected agent directory at
`pi-sandbox/retention/<root-and-layout-hash>.json`; write the attempt time and
retention value before the sweep. Do not add an active-session registry or
cross-process lock. Concurrent sweeps and a rare concurrent-resume race are
accepted best-effort behavior. Only an interactive sweep lasting more than
about one second displays `Checking for old sessions…`, before the TUI starts;
other modes and cleanup errors remain silent. System audit-log retention is
independent and remains host-owned.

## Service identity, rules and audit

Package one concurrent Linux Rust daemon with an ordinary root systemd unit.
Do not spawn per-user or per-connection service instances.
HTTPS-only deployments may also run in the foreground as an unprivileged account
with administrative inputs owned by that account; any Unix listener requires root.
Both Unix and HTTPS daemon listeners use bounded HTTP/1.1
`POST /v1/service`, protocol 1, for bootstrap, policy inspection and audit handles.
HTTPS clients use the complete build-selected endpoint URL's pathname, allowing
a reverse proxy to rewrite a custom public path to `/v1/service`. No suffix is
appended; query strings, fragments and URL credentials are rejected. Unix clients
retain the fixed route. Runtime state cannot replace either endpoint.
Unix identity comes from `SO_PEERCRED` plus bounded host account/group lookup;
HTTPS authenticates Basic ingress and accepts exact username assertions without
server NSS mapping. HTTPS rules reject numeric/group selectors. The official
client derives assertions from OS account/hardware sources, while documenting
that shared credential holders can impersonate asserted users.

Version-12 rules combine explicit permissions before overlaying defaults. Tool
pairs join in least-restrictive order; workspace allowed lists union and defaults
must agree; distinct backend/catalog/same-key environment values conflict.
Service model selection is a complete catalog source, never a personal merge.
MCP layers retain within-file ordering and main audit. Every file is structurally
validated, with matching tool/MCP/mode inventory checks against the active policy.
Local profiles have empty overrides and never discover these directories.

The daemon resolves effective file-backed Pi values after joining declarations;
local builds read their own references as the invoking user. Bound regular UTF-8
reads, strip one terminal LF/CRLF, reject NUL/empty values and return service
values as wire-only `{literal}` wrappers. Keep reference contents opaque to macro
expansion. Offline validation is symbolic; operational bootstrap resolves secrets.
Both sources feed the same scoped environment pipeline, with model authentication
restricted to its captured Pi map. MCP preserves its explicit projection rules.

Audit protocol 1/record schema 7 preserves existing tool, child, configured Bash
and export metadata while adding provenance and policy origin. Acknowledged intent
precedes effects; acknowledgment is syslog submission, not durable storage. A later
explicit external-message/export checkpoint can recover a failed audit attempt.
No event/effect replay, policy refetch, held-input scheduler or background-LLM gate
is introduced. The per-tool/export gate remains mandatory. Session changes fence
old handles and pending work. See [service](../docs/managed-service.md) for the
source, identity and deployment contract.

## Required Pi patch behavior

Keep the patch series as small and generic as practical. Limit downstream
changes to managed features, their admission boundaries and security updates
for dependencies used by or distributed with the pinned release. Do not add
repairs for native providers or other integrations excluded from the managed
product. Against Pi 1.11.0 the
ordered series has four patches:

| Patch                             | Integration responsibility                                                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `0001-managed-runtime.patch`      | Entry-point and SDK hooks, tool exclusion, sharing, lifecycle, skills, display, selected host tools, input admission and resume/cache defaults |
| `0002-managed-mcp-codemode.patch` | Injected MCP connections, bounded transports, catalog admission and Code Mode execution limits                                                 |
| `0003-managed-model-auth.patch`   | Configured compatible-model catalogs, captured environment and administrative-only model credentials                                           |
| `0004-dependency-security.patch`  | Pin fixed semver, Vite and Rolldown versions in Pi's workspace and refresh the generated coding-agent install lock                             |

Check the patched locks during release verification. On the next Pi upgrade,
drop dependency patch hunks covered by the new upstream locks.

The managed integration hooks provide these seams:

1. `main()` accepts a caller-provided model-runtime factory and consistently
   uses it for interactive startup and every authentication path, including
   read-only credential inspection, login and logout. The managed launcher rejects
   `auth login`/`auth logout` before calling Pi. Ordinary Pi keeps its native handlers.
   Startup with an embedding-owned model runtime skips personal credential migration
   while preserving the other user-state migrations.
   Its embedding-only `includeBuiltinTools` option defaults to true for ordinary
   Pi. Managed startup sets it to false; the session SDK then constructs an empty
   base-tool registry while retaining tools registered by the forced extension.
   Carry that choice through runtime recreation and reload. This excludes stock
   implementations, not managed tools sharing their names. Test explicit and
   wildcard tool selections followed by late tool registration, including
   unsupported `powershell` and policy-disabled replacement tools. Review new
   upstream tools explicitly instead of relying on a fixed built-in inventory.
   Set `restrictToolActivation: true` in managed main and SDK sessions.
   Only direct and model-only tools may appear in model declarations. Enforce this on explicit
   selections, refresh, reload and transcript replay, including earlier
   sessions that declared a now-indirect tool.
2. Model-runtime construction can exclude the internal provider/model catalog
   for every model type, including chat, image, and classifier models, without
   preventing explicitly configured providers from using Pi's trusted provider
   implementations. Refresh and provider recomposition must not restore excluded
   providers or fall back to their built-in catalogs after errors.
3. The managed interactive distribution rejects `/share` without exporting
   session content or invoking external sharing providers. It does not advertise
   that command; local `/export` remains available.

4. `main()` and the session runtime accept a generic synchronous workspace
   admission hook. It runs for initial session selection and every runtime
   recreation before target settings, instructions, or resources load. Resume and
   import validate before outgoing teardown; reload validates before resource
   refresh. Pi Sandbox supplies an exact canonical-launch-CWD check. The policy,
   executor, and workspace cannot be replaced through session RPC.
5. RPC replacement handlers rely on the runtime's single rebind callback for
   new/resume/fork/clone. They must not bind a replacement twice. Every genuine
   runtime gets a fresh forced extension instance; shutdown ends audit state and
   clears approval grants, while the process-owned executor stays available.
   The managed executor starts and probes through `beforeInterface`; each
   session-start hook also awaits its readiness before any managed tools become
   available. Metadata and invalid-CLI exits do not start a sandbox. Normal quit awaits the
   process-owned executor, managed host runners, and audit client cleanup from
   the session-shutdown hook, before Pi calls `process.exit`. The outer entry
   point uses that same idempotent cleanup if Pi returns or throws.
6. `main()` exposes a generic asynchronous `beforeRun` hook. After session
   selection and metadata/authentication exits, it passes the resolved mode,
   session manager, and optional resolved custom session directory and awaits
   completion before reading piped stdin, initializing themes, or starting any
   interface. Preserve custom storage selected through CLI, environment, or
   settings even with `--no-session`. Patch
   `0001-managed-runtime.patch` supplies this seam; retention policy,
   scanning, scheduling, and progress output remain in Pi Sandbox.
7. The same patch supplies `beforeInterface`, an awaited final initialization
   hook after diagnostics, missing-model and invalid-benchmark exits and before
   catalog refresh or interface dispatch. Pi Sandbox starts and probes its lazy
   process-owned executor here. Rejection propagates to the entry point for
   cleanup; no interface or model request starts with an unavailable backend.
   Help, version, model listing, authentication and invalid CLI paths do not
   invoke this hook.
8. The runtime patch preserves a nonzero `process.exitCode`
   on normal RPC or interactive quit. Explicit signal status is unchanged.
   Managed cleanup sets failure status and reports underlying errors before Pi
   reports an extension shutdown error.
   Cleanup still attempts and awaits every owned resource.
9. The runtime patch accepts an optional `displayVersion`
   in `main()` and interactive-mode options. Use it only for CLI version output
   and the TUI header, falling back to Pi's own version when it is absent. The
   managed entry point supplies its build identity; ordinary Pi behavior and
   Pi's internal version remain unchanged.
10. The runtime patch binds optional host `fd` and `rg`
    selections through build-time `PI_SANDBOX_HOST_TOOLS` literals. Resolve bundled
    `tools/bin/<name>` paths relative to the compiled executable. Check selected
    files before user-cache or PATH discovery; a missing or non-executable selected
    tool fails without downloading or falling back. Unselected tools preserve Pi's
    ordinary discovery. No policy, environment variable, or model-facing runtime
    option may replace a build-selected path. Qualify conflicting cache/PATH tools,
    missing selections and relocated package paths containing spaces.

11. The runtime patch accepts optional readonly
    `defaultSkillPaths` through `main()`, resource loaders and package managers.
    These roots use native auto-skill traversal and user settings filters with
    the agent directory as the pattern base. Top-level `source: "default"`
    resources have lower priority than ordinary user/project/package resources;
    identify them using both source and origin so a package named `default`
    remains ordinary. Preserve disabled first entries during literal/canonical
    path deduplication using Pi 1.11.0's `getResourcePathKey`. Load enabled defaults
    after explicit `additionalSkillPaths`, so personal names win. `noSkills`
    suppresses defaults while explicit paths keep native behavior. Retain roots
    on reload and every session recreation without changing project trust.
    Metadata keeps the authored root as `baseDir`, user scope, and top-level
    origin. Absence of the option preserves stock Pi behavior.

12. The runtime patch places ordinary `ui.setStatus` text
    between the native token/context stats and model information when the full
    text fits in their existing padding. Keep the native stats, provider, model,
    reasoning and routing decisions unchanged; retain at least two spaces on
    either side of inline status text. Sort and normalize statuses as before,
    measure terminal columns rather than string length, and preserve each
    status's ANSI styling. End ANSI-formatted inline statuses with a full SGR
    reset before independently applying the native model dim color, including
    when the extension leaves foreground, bold or background styling open.
    When all status text cannot fit, keep the
    existing dedicated, width-bounded status row. Status updates/removal and
    terminal resize take effect on ordinary footer rendering, without another
    API, repaint timer, custom footer or feature-specific rendering logic.
    Ordinary unpatched Pi extensions continue using the same public status API.

13. `0003-managed-model-auth.patch` adds a strict object model source and
    authoritative environment/auth policy. Object refresh never reads model files.
    Configured-only runtimes have no native provider base, no credential-file
    backend and no personal login/logout. Exclude the full provider list,
    including Google AI Ultra registered separately from `builtinProviders()`.
    Validate command expressions in all override headers, including image
    and classifier overrides. Native credential inspection resolves
    only administrative keys/headers; SDK/runtime overrides are rejected before
    effects. Authoritative runtimes reject provider and virtual model registration
    and disable network discovery on refresh. Registry header lookups use the
    captured environment even if model authentication is unavailable.
    Compatible OpenAI completions/responses SDK construction must not
    repair missing values with ambient keys, account IDs or custom headers.
    Test real compatible API dispatch with fake transports, including hostile
    ambient values and configured username headers. Reject unsupported model APIs
    and authored OAuth at admission instead of carrying hardening patches for
    unused native providers. Preserve ordinary Pi behavior when managed embedding
    options are absent; standalone extensions must not acquire managed restrictions.

14. The runtime patch exposes awaited `beforeExternalMessage` only on external TUI,
    print and RPC adapters, after initial extension `session_start`. It runs before
    fresh model input is accepted, including steering/follow-up and CLI initial
    messages. Reuse registered-extension-command classification; built-in commands,
    extension commands and human shell bypass the hook. Preserve RPC prompt command
    execution and native steer/follow-up rejection. Idle Alt+Enter delegates once
    to ordinary submit; active/compacting Alt+Enter checks once before queueing.
    Catch TUI hook failure internally, restore editor text/attachments and recall,
    and report it without an unhandled rejection. Print failures are nonzero; RPC
    returns an error. Do not hook `AgentSession.prompt`, queued draining, internal
    continuations or child sessions. Pi Sandbox owns audit reconnection policy.

15. Runtime options preserve managed launch behavior across native Pi changes.
    `defaultCacheWarmingMode` supplies `streaming` unless an explicit global user
    setting selects another mode; project settings cannot select paid warming.
    `resumeCommandPrefix` and `mapResumeFlags` retain the executable, admitted
    local config override, selected workspace mode, native resource restrictions
    and optional-extension preferences without exposing internal injected flags
    as user arguments. `--agent-dir` is consumed before the managed user-state
    snapshot and never selects policy, catalogs or extension code. Optional
    `parseAgentDir` defaults to true for ordinary Pi; the managed launch passes
    false because it has already consumed the state selector. Pi must then retain
    the remaining arguments and selected state environment without another scan,
    including a literal `--agent-dir` used as a prompt option's value. A resumed
    process resolves current policy and creates fresh session grants. Managed child
    environment snapshots omit `OSC7577_TOKEN` while the parent retains it for
    Pi’s terminal-resume handshake.

Pi 1.0's resource loader separates built-in factories from ordinary inline
factories. The forced `--no-extensions` flag disables the built-in factories and
user/project discovery while retaining the mandatory Pi Sandbox inline factory.
No separate `includeBuiltInExtensions` patch or invocation option is needed.

Tests carried in the patch series must prove configured-only model exposure,
absence of built-in fallback after configuration failure, and use of the
injected runtime by every retained entry path, and rejection of external session
sharing without accessing session content. They also prove that disabling
extensions keeps the mandatory inline factory while omitting built-in and
discovered factories. Pi Sandbox tests separately prove the forced
private-entry-point policy.

The mandatory upstream `footer-width.test.ts` suite proves inline placement,
native information and color preservation, exact fit boundaries with ANSI and
wide Unicode text, narrow-terminal fallback, and live status updates/removal.

Startup-hook tests must prove the awaited ordering for TUI, print, JSON, and
RPC, before stdin consumption and theme initialization, as well as the absence
of maintenance for metadata and authentication exits. Cover selected-session
access and effective custom session storage without adding cleanup logic to Pi.

Preserve Pi 1.11.0's run-start semantics: `before_agent_start` covers user and
extension-triggered custom-message runs. Managed prompt guidance uses their
shared system-prompt options without assuming a user `prompt`. A starting run
is busy; queued messages join that run, and cancellation during setup reaches
the run. Preserve print mode's nonzero exit for a final answer truncated at the
output-token limit. Test these upstream behaviors against the patched source.

Keep leading `@` and Unicode spaces literal in file-tool arguments. Display,
approval, audit, same-file coordination and execution must refer to the same
path. Only bare `~` and a leading `~/` select the executor's home. Do not
probe alternative spellings on the host or retry a lookalike filename.

Managed Bubblewrap and Seatbelt environment guidance distinguishes the executor's
actual tool home from the invoking OS account's home, without changing either
environment. Include effective CWD write access and tool-home scratch guidance
even when optional account-home metadata is unavailable. For read-only CWD, direct
source modifications and generated deliverables into the tool home and explain
that tool approval cannot override the filesystem boundary. Describe temporary
storage and its lifetime accurately for each backend; do not advertise the user-only
save command to the agent. Direct execution adds no home note or optional account-home lookup.
Keep the
account-home hint optional, independent of ambient identity variables, and
qualified by effective filesystem restrictions. Refresh the named prompt section
without duplicating or replacing other system-prompt contributions. File-tool
call rendering must not abbreviate absolute host paths using Pi's process home.
Use the public renderer override API, retain safe previews and result rendering,
and label explicit tool-home paths without resolving historical calls against a
new executor. Rendering must not read target files or change execution arguments.

Do not solve upstream merge conflicts by adding compatibility aliases or by
supporting both managed and obsolete launch shapes in Pi Sandbox. Reimplement
the behavioral seams against the new Pi structure, update focused upstream
tests, and remove patch hunks that are no longer needed.

## Upgrade procedure

To upgrade Pi:

1. Select a stable upstream release and record its exact version, tag, commit,
   official source-archive URL, and SHA-256 in `pi-source.lock.json`.
2. Extract the verified archive into disposable build storage.
3. Apply the existing patch series. If it does not apply cleanly, inspect the
   new upstream implementation and reimplement this specification rather than
   preserving obsolete code structure.
4. Build Pi and check the production adapter types against its patched declarations,
   including option-key coverage, nested options, and callback compatibility.
   Negative controls must reject removed options and incompatible signatures.
   Run the focused Pi patch tests and relevant upstream tests offline.
5. Build the private Bun entry point together with Pi and the Pi Sandbox
   extension.
6. Run Pi Sandbox unit, integration, direct-executor, real-Bubblewrap, package,
   install, and upgrade tests for applicable target platforms.
7. Inspect the final release archive for the documented version, platform,
   static assets, defaults, installer, and source commit. Generate and publish
   its checksum from the final release commit.

An upgrade is incomplete if the executable exposes an internal model, accepts
another extension, restores a stock tool implementation, redirects
administrative configuration through user state, or requires installed hosts to
download or build Pi.

## Installation contract

Client packages install one compiled application and selected tool/skill assets,
with no service units or daemon. Local-profile installs retain their configured
TOML/catalog on upgrades; `--replace-config` explicitly backs up and replaces
those defaults. Local candidate validation is offline and honors staging roots.
Service-profile installs contain no policy/catalog defaults, reject local-config
replacement/removal flags and validate required skill roots against live bootstrap
as the chosen unprivileged validation user before swapping traversable staged
payloads. `DESTDIR` remains offline packaging and requires host validation later.

The Linux daemon has a separate package with its manifest/ordinary unit. Preserve
administrator policy, rules, secrets and service state across client upgrades.
The service installer does not provision credentials or enable/start the daemon.
See [installation](../docs/installation.md) for exact layout and validation flags.
No wrapper, source-mode fallback, runtime download or compatibility broker remains.

## Command scheduling and cleanup

Preserve pinned Pi's parallel or explicitly sequential tool scheduling. Add no
serial queue, four-active ceiling or 64-outstanding rejection. Keep same-file
write/edit coordination across complete mutations and bounded transport frames,
arguments, input and output. Backpressure must not eagerly encode arbitrarily many
requests, and whole-frame control priority must keep cancellation/close responsive.

Managed schema 18 rejects `process_lifetime`; standalone schema 6 removes
`processLifetime`. One lifecycle permits background descendants to survive normal
completion and logical session changes. Per-request cancellation, timeout,
overflow, callback/spawn failure affect only that request; nonzero exit is normal.
Cancelled pre-launch requests must not execute. Every request settles once; delayed
start/result/control frames cannot affect another execution.

No timeout is implicit. Optional base-policy `execution.max_command_timeout_seconds`
converts positive finite seconds (including fractions, at most 2147483.647) to
milliseconds, rounded up. Shared `limits.maximumTimeoutMs` and standalone common
`maximumTimeoutMs` express the same cap. Omitted caller timeout inherits an
administrator cap if present; requests exceeding the cap fail explicitly. Start
one authoritative clock at successful launch, excluding approvals, mutation locks
and transport waiting. The Linux worker owns it. Keep startup/transport deadlines
separate. Apply per command to all seven tools and user shell; do not change host
Git, MCP or Code Mode timing. Reject scoped timeout overrides.

Match Pi's 100 ms post-exit idle drain, reset on output, with no absolute drain
deadline. Optional command timeouts remain active through drain; unlimited commands
can continue until quiet/closed/cancelled/output-limited. After leader exit,
cancellation/close detaches streams without sending a late PID/PGID signal.
Active process-group cleanup is best effort. Final Linux executor shutdown retains
its namespace boundary; fatal worker/transport failure can abort the executor.
Mac survivors retain original grants, without revocation or a parent-death guarantee.
Add no manager, watcher, guardian, observer, Python helper or descendant monitor.

Qualify Node and Bun, managed and ordinary packages, concurrency above 4 and 64,
peer survival on failures, timeout start semantics, lifecycle races, draining and
survivors, final Linux teardown, unchanged approvals and same-file coordination.

## CWD filesystem access

Every composed workspace mode requires `[filesystem].cwd_writable`, supplied by
common defaults or its mode overlay. Packaged host modes use `true`; confined
sandbox modes use `false`. Administrator-managed service user/group rules may replace that setting under
`[overrides.filesystem]`. Effective direct execution requires `true`.

The Bubblewrap backend always creates an explicit same-path CWD bind after its
private mounts: writable with `--bind`, read-only with `--ro-bind`. This preserves
visibility for `/tmp`-based workspaces independently of write permission and does
not by itself change host visibility. The main configuration also requires
`[filesystem].hidden_paths` (empty by default), a main-policy-only list of paths to
canonical directories or regular files. Directories use private read-only tmpfs
masks; files use separate empty inputs to `--ro-bind-data`. Both retain the
configured name while masking original contents, without persistent host
placeholders or host-file mutations. Silently skip missing targets at worker
startup; paths created later on the host may be visible until restart unless
another mask covers them. Reject permission errors, non-directory ancestors,
special files, and symlink components, including dangling links and symlink
ancestors of missing targets. Hidden ancestors precede
the CWD restore; explicit hidden descendants follow it. Broker filesystem overrides
change only `cwd_writable` and cannot clear these masks. Effective direct execution
requires empty hidden paths. Host Pi context/session loading remains outside the
tool namespace. Private temporary/runtime
storage remains writable. Read-only CWD exactly `/tmp` is rejected because its
bind would mask private `/tmp`. Existing root and private-system-path overlap
rejections remain enforced. The setting applies to built-ins and user shell;
managed host tools retain their declared host authority.

Managed schema 18 requires `[filesystem].denied_paths`, empty for
Bubblewrap/direct. macOS Seatbelt rejects hidden paths
and local networking, and accepts canonical existing file/directory denials, skipping missing targets at startup.
Symlink components, non-directory ancestors, special files and permission errors
still fail closed; paths created after being skipped may be visible until restart. A denied
ancestor admits only CWD; explicit interior denials remain effective. Denials are
access restrictions, not empty masks. CWD and real host scratch writes follow
the configured policy without private /tmp or mount namespaces. Standalone
schema 6 exposes the same backend through the existing neutral executor and tool
factory, without managed approvals. Both consumers must fail closed, preserve
streaming/cancellation and require the fixed system /usr/bin/sandbox-exec.
macOS clients may use remote HTTPS bootstrap/audit; no local service is installed.
Host Git remains separate.

## Managed MCP and code-mode seams

Patch `0002-managed-mcp-codemode.patch` extends the exported factories with
policy-neutral composition options. The main configuration, account macros,
credentials, tool policy, grants, audit records, and invocation concurrency stay
in Pi Sandbox.

Pi's stateless MCP `2026-07-28` negotiation remains available for admitted servers.
The entire connection setup, including an initialization fallback and one stdio
restart, shares one 30-second deadline. Managed clients disable automatic tool
resends: a header-mismatch response, `input_required` (including state-only
responses), or an extension-result continuation fails that attempt and withdraws
the connection's catalog. A later explicit invocation may reconnect and obtain
fresh authorization; no prior tool call is replayed. Malformed stateless tool
responses also withdraw the catalog. Stateless subscription setup is bounded,
and the first acknowledgment triggers a catch-up catalog refresh. A rejected,
ended or failed subscription or refresh withdraws the catalog instead of
retaining stale tools or reopening automatically.

HTTP MCP policy may select a raw bearer credential with `bearer_token_from_env`.
Resolve it from the same effective Pi environment snapshot as `headers_from_env`,
prefix it with `Bearer `, and pass it through the existing bounded header path.
Reject competing Authorization header sources case-insensitively. Missing or
invalid credentials make only that server unavailable; never expose token values
in diagnostics or enable provider authentication as a fallback.

The MCP factory accepts an injected connection configuration and transport factory,
a synchronous whole-catalog adapter with original server/tool provenance, and
connection-state callbacks. It adapts every complete catalog before publishing
any definitions, and withdraws definitions before reconnect or shutdown. Pi
Sandbox validates the catalog and installs its wrappers before publication.
Managed connections prepare discovery before approval. For an opted-in HTTP
OAuth server, Pi can refresh the same grant after HTTP 401 and retry the
identical request once under the original approval, audit intent, and deadline.
An expired session fails the attempt and withdraws the catalog. An OAuth
connection can make one bounded background reconnect after HTTP 404. Proactive
refresh prepares a new connection and catalog before approval when the access
token changes, including for servers that bind session IDs to tokens. A catalog
refresh failure withdraws the server.

The managed OAuth fetch must take precedence over the HTTP transport fetch
on 401 refresh, preserving endpoint validation and the response size bound.
Use Pi 1.11.0 pending namespaces for Code Mode discovery during initial
connection and reconnect. Withdraw stale waits on disable, exposure change,
replacement and shutdown. Keep connection errors generic and offer sign-in
only for authorized OAuth servers. Retain namespace aliases and script-only
exposure for tools whose schemas Pi cannot declare. Only admitted demoted
tools may trigger Code Mode activation or appear in a diagnostic. A server
configured for Code Mode can activate discovery and register its namespace
before its catalog arrives. This grants no access to excluded tools.
Preserve ordinary approval, auditing and limits on calls that waited for a
namespace.
Transport wrappers forward per-request cancellation options. MCP structured
content may be an object, array, primitive, or null; preserve the result without
coercing it into an object or weakening the invocation policy.

Pi 1.5 normalizes tool arguments with `pi-schema` before dispatch. Keep managed
catalog admission and its non-coercing TypeBox validation gate; authorize and
dispatch the same frozen normalized request. Raw model arguments remain unchanged
in the transcript. Test numeric and array coercion, nullability, formats and
references across direct and deferred MCP tools, including mutation during an
approval wait. Do not add an extension-loader compatibility import to the compiled
application: import TypeBox types from its declared dependency.

A restricted management option reuses the stock MCP menu for admitted servers.
An awaited callback validates and saves enabled/exposure preferences before runtime
changes; failures and late callbacks cannot mutate a replacement session. It offers
approved exposure choices and OAuth actions for main-policy opted-in HTTP servers,
with sanitized status. The managed adapter persists only presentation
preferences from user `mcp.json`; unknown servers and connection fields are inert.

Explicit options disable extension-registered servers, model provider
authentication, raw server logs, resources and resource templates, roots, and
other non-tool protocol capabilities. MCP OAuth uses Pi's public client
authorization-code flow, `mcp-auth.json` store, and managed network controls.
Require same-origin protected resource metadata challenges, HTTPS OAuth URLs,
and bounded responses. HTTP to literal loopback endpoints is available for an
HTTP loopback MCP server. Reject redirects. Both the restricted menu and
managed login/logout CLI use the same configured client ID and grant.
The grant's refresh lock serializes local credential removal, browser state
updates, and token exchanges. Shutdown waits for a refresh to save rotated tokens.
HTTP query parameters survive every POST, GET, and DELETE. JSON/error bodies are bounded as
they are consumed, matching SSE message bounds. Managed setup/catalog refresh
have an absolute 30-second deadline; lists have at most 64 pages, 1024 tools, and
8 MiB. Progress does not extend invocation deadlines. Stdio process-group
ownership outlives the group leader, and its remaining descendants are killed
when the leader exits or the transport closes.

The code-mode factory accepts generic execution limits, registers one active
script per managed instance, and aborts/awaits that script on session shutdown.
Pi 1.11.0 implements the execution loop in shared `runtime/execution.ts`; place
the managed limits there so every supported VM launcher enforces them, retaining
the portable engine and upstream linear-time output handling.
Pi Sandbox keeps code mode inactive by default, honors Pi's merged `defaultTools`
and `codemode.mode` settings, and applies CLI inclusion/exclusion ceilings to
initial activation and later MCP autoactivation. The administrator flag controls
registration. CLI modifier-only `--tools` lists adjust the managed defaults;
plain lists replace them. Final subtractive modifiers, explicit exclusions, and
`--no-tools` remain managed availability ceilings even for MCP autoactivation and
nested calls. Additions never broaden the effective TOML. Plain allowlists and
exclusions support `*` patterns; modifier entries use exact names. `--no-mcp`
suppresses managed connections as well as the upstream built-in factory.
Preserve stock `model-only` exposure to prevent recursive code-mode
calls. A fixed 3000-token declaration budget and omitted `models` bridge remain
managed constraints. The runtime caps source bytes, deadline, total and
concurrent bridge calls (including discovery helpers), and accumulated UTF-8
output bytes. Each serialized nested reply (including errors) and store-write
journal has the same byte ceiling, independently of aggregate visible output.
A source pragma may only shorten the administrator deadline.
Normalized tool-name collisions are rejected. Nested calls still use
`ctx.executeTool`, including the normal permission pipeline; the VM provides no
host JavaScript APIs. Script completion waits for canceled nested operations to
finish their local cleanup. Managed cancellation during delayed WASM startup
also waits for the late launcher to receive its shutdown request. Ordinary
unmanaged execution keeps Pi's prompt cancellation result during delayed startup.
Requesting worker termination does not await actual worker exit: a
non-interruptible WASM operation may finish later. Preserve the managed process-wide
admission limit of two live Code Mode workers, counting cancelled workers until
actual exit and rejecting further launches while both slots remain occupied.
Pi's unmanaged worker queue and `PI_CODEMODE_MAX_WORKERS` override must not alter
managed admission or deadlines.
This is separate from ordinary command concurrency and nested-tool limits.
MCP and code-mode output can be kept inline without writing host temporary files
inaccessible to sandbox tools.

Offline patch tests exercise factory composition, raw provenance and atomic
catalog rejection, tools-only initialization, no implicit authentication or
request replay, HTTP URL/query preservation and bounded body reads, VM limits,
absence of host APIs, nested cleanup ordering, and inline-only result handling.
These tests run during the release build alongside the existing integration
seams. Keep the QuickJS WASM asset and worker entry in the compiled release.
The private Bun build must resolve compiled package exports rather than the
upstream development tsconfig's source aliases. Runtime setup and the managed
factory must share one compiled Pi configuration module so the registered
embedded-WASM path is visible to code mode. Check the bundle metadata for that
single runtime and its embedded QuickJS asset; the packaged smoke test must
execute a real script. Disable Bun's project `bunfig.toml` and `.env` autoload
in the compiled application; project files cannot inject startup environment.

## User-only sandbox saving

The forced extension owns `/sandbox save`. Admit it only for `ctx.mode === "tui"`
and enabled effective main export policy with a confined backend and either writable
or read-only CWD. Await
`ctx.waitForIdle()` before listing; this does not stop background descendants. Never
register a model tool, use `hasUI` as the admission check, or expose the export-source
capability through `SandboxExecutor`. RPC dispatch must not acquire host publication.

Permit reviewed host destinations inside writable CWD while excluding private
sandbox scratch. Preserve required audit, fresh-inode/no-truncate, no-replace and
observed path/identity checks. Accept surviving background destination/staging/
replacement races under host-user authority, analogous to host Git cloning;
hashes identify copied bytes, not durable destination integrity. Do not add a
process monitor or confined writer to this integration seam.

Cancel and await an active picker or copy on the outgoing `session_shutdown`, before
ending its audit session or releasing the process executor. Recreated logical-session
extensions get fresh controllers while the process-owned source keeps its existing
private roots. `0001-managed-runtime.patch` adds an awaited
`beforeInteractiveQuit(context, signal)` callback to `main()` and interactive mode.
It runs before the terminal stops or session teardown begins, only for ordinary
interactive exits. False or rejection keeps the session open and clears any queued
shutdown request. Concurrent quit requests share the pending decision. Signals
abort the pending callback and proceed with the existing shutdown path; crashes
and terminal loss retain their emergency paths. RPC and print never invoke it.
The managed application binds the current extension's user export controller to
this callback. With saving enabled, Yes opens the picker, No permits exit, and
Escape or an incomplete/failed save cancels exit. No automatic preservation occurs.

## SDK subagents

The reusable subagent package uses public Pi 1.11 SDK sessions for both ordinary
and managed parents; it does not launch a child CLI or use internal RPC transport.
The managed host must pass `includeBuiltinTools: false` and
`restrictToolActivation: true`, bind only wrapped tools
and use the application-owned `ModelRuntime`. The existing patched SDK option
remains authoritative across refresh and resume. No ordinary package code may
depend on that option or import managed application code.

Each child has its own tool/Code Mode context, transcript and cancellation signal.
Approval and audit ownership remain with the root logical session. Child identity
is trusted invocation metadata, never a new grant scope. Live MCP revisions,
disabled tools, user exclusions and nested tool authorization must remain enforced
in child sessions. Closing or replacing the root revokes old child admission and
disarms completion delivery before releasing shared resources.

Keep observation compatible with stock Pi: discover `/subagents-rpc` through
`get_commands`, send strict versioned control envelopes via `prompt`, and return
correlated custom entries through `entry_appended`/`get_entries`. A handled prompt
does not itself confirm control success. Rebind observer epochs after replacement;
old task IDs cannot control a resumed task. Do not add managed RPC commands or
inject observation records into the model conversation. Qualify ordinary Node/Bun
RPC parents and the compiled managed parent with offline providers.
