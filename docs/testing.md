# Testing

## Reusable extension acceptance

Shared package unit tests run with `npm run test:unit`. `npm run test:extension`
builds and inspects all three extension tarballs, checks their emitted JS/declaration imports,
and starts stock Pi 1.11.0 against independently extracted artifacts. Sandbox is
installed without Git or permissions; Git is installed alone and with sandbox.
Subagents are installed independently of both other extensions.
No workspace package links are admitted. Provenance includes Git's bundled runner.

To exercise a bundle-bearing artifact, run each package script with the same
build input:

```sh
node scripts/test/sandbox-extension-package.mjs --distribution /path/to/distribution.toml
node scripts/test/git-extension-package.mjs --distribution /path/to/distribution.toml
node scripts/test/subagents-extension-package.mjs --distribution /path/to/distribution.toml
```

`verify:release -- --distribution FILE` propagates that selection to both
package tests and the managed release. It supplies the verified directory to
native test fixtures through test-only `PI_SANDBOX_TEST_TOOL_BUNDLE`; product
runtime code does not read this variable. Package paths must be outside writable
workspaces, and Node/Bun acceptance must test the extracted package.

Linux sandbox acceptance requires Bubblewrap, Node 24 and Bun 1.4.5+ stable and checks
both worker runtimes, conversation replacement and persistent background jobs.
Direct acceptance also exercises ordinary and nested parallel tool calls.
Git acceptance uses local HTTP repositories and scripted local model responses
for ordinary/nested Code Mode cloning, restrictions, exclusions and repeated
sessions. Both extension load orders run with direct execution on Linux and
macOS, with Seatbelt on macOS, and with Bubblewrap on Linux. Temporary paths are canonicalized before
configuring the workspace. Managed tests cover mandatory approvals, exact canonical snapshots,
per-call cancellation, audit failure, MCP and nested Code Mode. No live provider
is contacted. Standalone direct acceptance runs stock Pi under Node and Bun
without requiring Bubblewrap and preserves output, cancellation and tool rendering.

Pi Sandbox tests are offline. They never invoke a live model provider and never
depend on provider credentials.

Subagent package acceptance runs a stock Pi RPC parent and real SDK children
against an offline scripted provider under Node and Bun. It covers real file
reads, transcript resume, observations outside model messages, enabled/disabled
configuration and new-spawn quota rejection with resumes allowed at the limit. SDK tests additionally exercise
function-backed provider credentials, repository context, file-backed extended
tools and a real local stdio MCP fixture. Controller tests cover concurrent
admission, cancellation, startup failure, timers and durable quotas. Cancellation
tests distinguish user notifications from tool-requested suppression and retain
parent-abort, shutdown and stale-task guards; UI tests cover
bounded terminal-safe Markdown previews, modal navigation, initial status hiding,
stale controls and approval focus. Optional-extension tests cover persisted user
choices, CLI precedence, administrator ceilings, hidden definitions, calls disabled
while awaiting approval, startup failures, and guidance following effective tool selection.
The mandatory upstream footer-width suite covers inline extension status, ANSI
width handling, and narrow-terminal placement without losing native stats/model text.

Opt-in dialog acceptance uses a file-backed `model-only` tool under stock Pi RPC
and extracted packages on Node and Bun. It verifies unchanged titles, concurrent
requests answered out of order, a parent turn ending before children ask,
cancelled and late replies, and shutdown with a pending dialog. The same tool
reads immutable child identity during factory loading, startup and execution,
rejects child writes while allowing a parent write, and observes a new task ID
after resume without consuming spawn quota. Forwarding-off controls still expose
child identity and return default answers without emitting dialog requests.
SDK and unit tests cover select/confirm/input arguments and answers, missing or
stale parent UI, caller/child cancellation, explicit timeouts, forwarding failures,
unaffected siblings, standard-child exclusion and unsupported UI methods.
Context tests cover duplicate module imports, sibling isolation, malformed query
responses and disposal; managed tests keep application-owned approval routing.

Final-report acceptance returns a multibyte, JSON-escape-heavy report exceeding
100 KiB from real SDK children. Both stock Pi runtimes, the bare extracted package
and the compiled managed smoke reconstruct the exact report from the automatic
prefix plus cursor pages, and separately from page zero. They require an explicit
truncation notice with a usable `inspect_agent` call, whole-response 16 KiB bounds,
stable repeat reads, unchanged compact status inspection, no child rerun, no
callback duplication and unchanged spawn counts. Waiting-mode acceptance also
proves unread report pages do not delay final `agent_settled`. Unit tests cover
capture beyond 128 blocks, the exact 16 MiB retention ceiling and overflow,
artifact/manifest failure distinctions, invalid or stale cursors, reload, orphan
files, generation cleanup and retention.

The opt-in standalone `waitForChildren` policy is exercised against unpatched Pi
RPC: staggered child completion, parent continuations that delegate again,
resuming children without consuming another spawn allowance, child failures,
user cancellation, queued steering and follow-up input during a child wait,
parent abort and shutdown during the wait. The default background policy remains
a separate control.
Delivery/controller tests cover cleanup and persistence failures, suppressed and
duplicate callbacks, stale generations, final-settlement guards, recovery after
parent errors (including recovery of settled results), cancellation beyond its
wait limit, terminating tool batches, and queue-check timer cleanup. These checks
must not replace the existing managed or standalone acceptance suites.

The packaged Linux and native Seatbelt smoke entry points include
`subagents-smoke.mjs`: real managed children, CLI override visibility/guidance and
menu locking without changing saved preferences, user cancellation callbacks,
parent-to-child and child-to-parent
session grants, disabled-tool exclusion, shared file operations, child previews
and new-spawn limits. Host and policy tests retain live-definition checks, child
invocation/audit context and cleanup. All providers in these tests are local
fixtures; do not invoke live model providers.

## Verification sequence

Install dependencies with `NODE_ENV` unset, then run the fail-closed local
release verifier:

```sh
env -u NODE_ENV npm ci
env -u NODE_ENV npm run verify:release
```

To use a previously downloaded pinned Pi source archive, pass it through:

```sh
env -u NODE_ENV npm run verify:release -- --pi-source-archive /path/to/pi-1.11.0-source.tar.gz
```

The verifier requires [online advisory checks](#dependency-advisories) and the
[platform prerequisites](#local-release-verification). It runs formatting,
lint, type checking, Rust service checks, unit,
integration, real-Bubblewrap, package/install, build, archive inspection, and
packaged executable diagnostic checks as distinct observable steps. A supported release
host must execute the Bubblewrap suites rather than accepting a skip caused by
unavailable namespaces.

`build:release` is the separate build/package/integrity entry point. It does
not run behavioral tests. Both workflows check source pins, configuration,
manifest/SBOM inventory, package layout and checksums. The verifier always
checks patched Pi dependencies before building Pi, runs the patched-source
API controls and upstream/theme suites, and checks the extracted client SBOM
before the packaged executable tests. Linux also checks the service archive.
Output files move into place only after verification passes.
`scripts/test/release-advisories.mjs` exercises scanner and inventory checks using
offline fixtures.
`scripts/test/release-workflow.mjs` checks import/CLI behavior, failure cleanup,
verification environment propagation, platform selection and fixture isolation.
The exact local production artifact retains its isolated runtime smoke with
auditing disabled in a temporary policy copy. Production service endpoints are
never contacted by release verification. Every build also qualifies separate
fixed-local, override-enabled local with HTTPS auditing, and HTTPS service fixture
artifacts; Linux additionally qualifies Unix service clients. Fixture descriptors
use the same source, patches and native inventory but private temporary paths and
fresh CA/certificate/password inputs. They are not the production bytes and are
never distributed. Exact production checks cover version/capabilities, source
controls, offline bootstrap validation and integrity/provenance.

With `--macos-pkg`, both workflows inspect the flat package's destination,
architecture and minimum macOS version, root-owned modes, signed bundle and
complete extracted inventory. The PKG and archive share the extracted client
checks for required files, manifest identity and inventory. If selected, the disk
image is mounted read-only to confirm it contains the exact PKG.
`verify:release` validates offline bootstrap through the extracted app's CLI.
It also stages the HTTPS service runtime fixture in an app bundle and starts it
through a CLI symlink.

On the intended native macOS architecture, use a disposable HTTPS distribution
with the username `fixture`, `send_machine_id = false`, and a custom test CA.
Set its endpoint to `https://127.0.0.1:<unused-port>/fixture-service`, and
include GNU `cat` in its pinned tool inventory. Set `tls_ca_file` and
`basic_password_file` to `certificate.pem` and `password` in a private
fixture directory alongside `key.pem`. Build with `--macos-pkg`, then run:

```sh
node scripts/test/macos-pkg-smoke.mjs /path/to/fixture.pkg /path/to/fixture
```

The smoke test checks the Finder entry in the packaged app and exercises its
terminal script with a disposable home directory. It checks workspace creation,
reuse, and rejection of symlinks and files at the workspace path. It runs the
PKG's command-link hooks against a staged volume and
checks the link target, repeated execution, and refusal to replace existing
files and legacy links. It starts a loopback HTTPS service and launches the
extracted app's RPC interface through a symlink as the invoking user. It checks
authentication, a real Seatbelt file denial, writable CWD, a denied write
outside the workspace and the bundled command path. It needs no system
installation or live model provider.

Distribution and transport regressions cover full HTTPS endpoint paths for both
service and local-audit profiles on Linux and macOS, including custom paths,
escaped path segments, trailing slashes and the root path. Requests must use the
configured path without appending `/v1/service`; Unix retains its fixed route.
TLS hostname/trust checks, Basic authentication and rejection of URL credentials,
query strings and fragments remain enforced.

Linux verification requires rootful mount isolation, `sudo -n`, Python 3 and
OpenSSL. The real daemon and a distinct non-root account operate within a random
protected `/run/pi-sandbox-verify/<run-id>` tree, with a private `/dev/log` mount.
Missing privilege is a failure, not a skip or single-UID user-namespace substitute.
`scripts/test/managed-service-matrix.mjs` builds fixture binaries and its Python
driver qualifies real Unix/HTTPS bootstrap, identity and audit recovery with local
scripted model responses. macOS uses a test-only HTTPS protocol fixture on each
native architecture; this does not qualify a native macOS daemon.

`service/tests/root-smoke.py` separately exercises the real root daemon at the
supported 16-listener, 4,096-connection and 8,192-session ceilings, recording memory,
thread and descriptor high-water marks under the unit's descriptor limit. Its
synthetic pressure UIDs hold sockets without making account-dependent requests.
Actual Unix identity/request checks and account separation remain in the matrix.
The same isolated harness also runs the binary as a non-root UID with account-owned
HTTPS inputs. It verifies real TLS bootstrap, username rules and secret reads,
audit delivery and denied-syslog failure, and matching `--validate`/startup rejection
of Unix or mixed listeners without partial activation. Wrong file owners, unsafe
modes, symlinked ancestry and root access to user-owned input trees remain negative
controls. These checks never send records to the host log service.

On macOS the verifier requires real Seatbelt controls and both Node/Bun runtime
fixtures. It selects Bun from `PI_SANDBOX_TEST_BUN`, `PI_SANDBOX_BUN`, or the
test host's `PATH`, in that order; use the verified release toolchain. Genuine
documented GNU prerequisites or the distribution's verified tool bundle are
required for direct and Seatbelt tests.

Linux real-Bubblewrap tests also require Python 3 for offline socket-family and
namespace probes. This is a test-host dependency, not an application runtime
dependency.

Shared-skill verification includes strict main-policy parsing, identity carry-through
and service-rule rejection, invoking-user root checks, installation candidate checks,
and prepared-tree/mode inventory validation. Both staged installers cover mode
restoration, upgrade removal, retained-policy checks and malformed inventories.
The patched-source checkpoint runs native skills, SDK, package-manager and
resource-loader suites plus default-root and managed-main forwarding tests, and
an API negative control for `defaultSkillPaths`. Compiled RPC smoke checks
separate user-state directories, personal precedence, path filters, `--no-skills`,
explicit skills, runtime recreation, and ordinary confined script execution.
The same shared-skill smoke is wired into the native Seatbelt review build.
The local fixture provider also exercises managed reads and approved Bash against
shared assets without contacting a live provider. Staged macOS installer checks
on Linux do not qualify native macOS execution.

## Test layers

### Unit

- strict versioned TOML parsing;
- compiled extension catalog, manifest, schema, identifier, and collision
  validation;
- required extension selection and exact dynamic model-tool policy sets;
- strict `none`, `local`, and `host` network modes, and optional administrator command timeout caps;
- execution-backend overrides, `none < local < host` joins, omission inheritance,
  preservation of the base command timeout maximum, and rejection of removed lifetime fields;
- required CWD write-access configuration, parent inheritance and user/group overrides,
  with direct/read-only rejection before and after override application;
- required hidden paths, strict path syntax and uniqueness, immutable
  main-policy inheritance, direct-mode rejection, and mount ordering around CWD;
- account-home expansion for configured hidden paths and all scoped environment
  values after account override merging, independence from ambient `HOME` and CWD, literal
  nonmatching strings, post-expansion bounds, and installation validation without
  account-home lookup;
- required session retention, integer bounds, explicit zero-disable behavior,
  and rejection of user/group retention overrides;
- last-use timestamp updates, daily scheduling and policy-change retries,
  shallow default/custom storage scans, bounded expired-header checks, symlink
  and malformed-file skips, current-session preservation, and nonfatal failures;
- delayed interactive cleanup progress without output in print, JSON, or RPC;
- all required model-tool policies and unknown-field rejection;
- mode and session-grant decisions;
- memory-only grants scoped by approval subject;
- no-UI, prompt cancellation, and prompt failure denial;
- bounded, terminal-safe Bash classification reasons in approval prompts, with
  unchanged choices, decisions and prompts for requests without a failed analysis;
- managed-executable argument filtering;
- rejection of Pi package-management commands;
- build-gated configuration selection, rejection in managed builds, and absolute model-path resolution;
- effective-UID root rejection for Pi, help, and worker execution, with only
  installer-owned validation commands admitted as root;
- strict system-versus-bundled Bubblewrap distribution selection and immutable
  compiled runtime path;
- strict service protocol and user/group TOML parsing, named/numeric selectors,
  primary/supplementary membership, least-restrictive joins, conflict rejection,
  and bounded host resolver failures,
  global-plus-combined-rule scoped environment overlay, missing-drop-in inheritance,
  environment bounds and reserved-name rejection, dynamic
  User/group rule execution and tool override validation, effective backend/network
  validation, active-policy cross-checking, atomic
  per-user override merging, and the compiled Bun client's bounded HTTP/1.1 request flow;
- bounded MCP user/group approval layers and separate enabled flags, per-file
  first-match/default resolution, complete-pair joins before main defaults,
  Unicode pattern parity, canonical whole-layer deduplication, global audit
  preservation, strict authored/wire versions and pre-write response bounds,
  unknown matching server rejection, effective code-mode dependency validation,
  and disabled-server credential, executable and transport suppression despite
  saved user enablement preferences;
- direct-argv host execution, per-extension declared environment admission,
  cross-extension and Pi-variable isolation, inherited-variable removal and
  fixed overlays, bounds, process-group cleanup, and fixed launch CWD;
- Git locator parsing, exact scheme/host admission, safe derived destination,
  and rejection of options, local transports, bad basenames, and arbitrary
  targets;
- managed Git destination defaults, strict main-only selection, effective-backend
  rejection after account override merging, exact audit targets and missing-capability
  failure without host fallback;
- standard Pi tool-only factory capture, declaration matching, and policy wrapping;
- command/input/output/time limits and cancellation; and
- exact dynamic tool-catalog construction.

Reusable tool regressions cover per-stream UTF-8 decoding for model and user
shells, single-file grep limits and unambiguous filename/context records,
bounded-capture notices, and write-preview cache invalidation with injected
keybinding hints. Rendering fixtures continue to reject host-file preview reads.

File-backed Pi environment tests cover strict authored `{file}` versus wire
`{literal}` parsing, Pi-only admission, literal preservation including BOM and
macro-looking bytes, LF/CRLF handling, empty/NUL/UTF-8 and byte limits, regular-file
checks, ordinary symlink/permission behavior, and path-free failure messages.
Runtime tests cover service overlay before base reads, matching-only service
reads, conflict checks before I/O, per-request snapshots and fresh subsequent
reads, post-resolution aggregate limits, symbolic installation validation,
explicit MCP mapping and unchanged sandbox/extension environment isolation.

Standalone subagent tests cover explicit-config failures, process-instance
ownership and stale PID recovery, bounded child activity, observer errors and
persistent forwarding quotas. The packed-package RPC smoke exercises activity
forwarding with stock Pi under Node and Bun, including resumed task identities,
text/tool events, and parent waiting/input/cancellation with forwarding enabled.
The process-identity probes for macOS and Windows require native qualification;
Linux tests do not qualify those platforms.

### Workspace modes

Configuration tests qualify schema 18 with partial common values, complete
invocation replacement, optional bounded descriptions, own-property mode lookup,
all-mode validation and exhaustive common audit coverage. Invalid unused entries
and disallowed modes must fail. Verify command-set ID consistency across every
authored Bash entry, normalized equivalent forms, complete class/command-set
removal after replacement, and the 1 MiB source boundary with bounded file reads.
MCP auditing and runtime tool audit choices must remain unchanged.

Broker/client tests use rule/protocol 11 and cover allowed-list inheritance,
empty grants, cross-file union, within-file duplicate rejection even when
unmatched, canonical wire lists, default agreement/conflicts and aggregate bounds.
Application tests reject unknown inventory names, empty effective access and
invalid defaults even with a permitted CLI selection, then apply ordinary
account tool/filesystem policy after selection. Platform failures must occur
before service access and during installation/backend queries; recheck platform
constraints after overrides.

CLI tests preserve prefix ordering, conditional/unconditional Pi value handling,
real and consumed end-of-options markers, optional-extension switches, exact
policy-free version queries and private-entry guards. Listing must show only
permitted names/descriptions and the effective default, without models, main
environment-file reads, MCP or executor startup. Keep operational root rejection,
reject incompatible listing arguments and preserve ordinary machine-readable
streams. Diagnostics report selection metadata and final policy without adding
mode labels to the model prompt.

`scripts/test/workspace-modes-smoke.mjs` runs against the packaged managed
executable from both Linux and Seatbelt smoke entry points. It checks schema-14
rejection, listing without model or main-secret files, permitted descriptions
and default, real writable/read-only behavior, and fixed selection across
`new_session`. Native backends remain separately qualified on supported hosts.
Installer checks reject retained old schema before binary replacement; migrated
single-mode policies and fresh per-platform defaults retain their documented
behavior. Ordinary extension consumers retain their own configuration contract.

### Integration

A deterministic fake Pi API loads the built extension without contacting a
provider. It proves that:

- all seven non-disabled replacement tools register with the expected names;
- selected, non-disabled managed-extension tools register while unselected or
  disabled extension tools do not;
- managed API version 3 call summaries render identifying fields in Pi's tool
  card and reject control characters or oversized output;
- user/group complete policies can deny or disable `git_clone` and other selected tools,
  while environment values alone never alter the tool catalog or decisions;
- disabled tools are absent;
- allowed and approved calls execute the exact immutable request through the
  tool's declared sandbox or host boundary;
- denied and cancelled calls never reach an executor;
- model Bash is policy-gated while user `!` shell runs without a prompt;
- `/sandbox` diagnostics report the admitted mount policy, effective tool
  policy, and current session grants without invoking the executor;
- every user-shell error explicitly blocks instead of falling through; and
- session shutdown clears grants without closing the process-owned sandbox;
- enabled retention refreshes session modification time on logical session
  activation, and disabled retention performs no timestamp maintenance.

Host-tool integration uses a mocked host executor and local fixtures only. It
proves that `git_clone` constructs `/usr/bin/git clone --` with one derived
child. Tests do not contact Git hosts or a managed service.

### Real Seatbelt (macOS)

Run native acceptance on each intended macOS architecture; an arm64 pass does
not qualify x86-64. Exercise both the managed compiled Bun application and the
independently packed standalone extension with stock Pi under Node and Bun.
Keep tests offline with local scripted model responses and local socket fixtures.
Require native prerequisites instead of silently accepting skips:

```sh
PI_SANDBOX_REQUIRE_SEATBELT=1 PI_SANDBOX_TEST_BUN=/absolute/path/to/verified/bun \
  npm test -- packages/sandbox-extension/src/runtime/seatbelt-executor.test.ts \
  tests/integration/seatbelt-tool-flow.test.ts
```

The compiled review-build smoke uses a release explicitly built with
`allow_config_override = true`; ordinary managed releases keep that setting false:

```sh
node scripts/test/seatbelt-packaged-smoke.mjs /absolute/path/to/review/pi-sandbox
```

This smoke exercises the installed compiled application, RPC/session replacement,
managed approvals and MCP/Code Mode against local fixtures. Independently packed
standard-extension acceptance remains `npm run test:extension`.

Verify all seven tools, user `!`, canonical CWD, read-only and writable CWD,
ordinary outside reads with denied writes, real host scratch, and existing
canonical file/directory denials. Exercise files under writable and read-only CWD,
ancestor restoration, sibling access, blocked reads/writes/unlink/replacement and
ancestor renames, atomic host file replacement without losing protection or command
availability, rejected symlink/type substitution, missing leaf/parent skips and later
creation, dangling/ancestor symlinks, permission errors and special-file rejection.
Native checks must deny new hard links and forced clones of protected files into
writable CWD or scratch, with working positive controls for each operation.
Probe forced-clone support outside Seatbelt first: a runtime returning `ENOSYS`
cannot exercise that control and must report it explicitly without skipping its
hard-link or other denial checks. Never count an unsupported operation as a policy denial.
Qualify both native Node/Bun execution and compiled/standalone package paths. Reject unsupported `local`, removed lifetime fields,
nonempty hidden paths, symlink-component/non-directory-ancestor/special-file denials, contradictory grants and
unknown launcher fields. Verify none/host networking, no direct fallback, bounded
input/output, concurrent execution, cancellation and close, and accurate diagnostics.

Scheduling does not exclude surviving descendants. Include an explicit
residual-risk test demonstrating that background descendants may outlive ordinary
foreground completion with their original grants. Cancellation/close cleanup
attempts apply only while the direct child remains active. Test fixtures must
reap their own intentional survivors without adding a production observer or
service. Re-run Linux Bubblewrap/direct checks when shared code changes.

### Real Bubblewrap

Tests execute a disposable fixture through the installed `bwrap` binary and
prove kernel-observable properties:

- `pwd` and absolute paths match the host launch CWD;
- the launch CWD can be created, changed, and deleted;
- an existing fixture outside the launch CWD is readable but cannot be changed;
- read-only CWD access retains an explicit same-path bind after private mounts;
- with model Bash allowed, Bash/write/edit cannot mutate read-only CWD files or
  other host files, while read operations still see CWD contents;
- read-only `/tmp`-based workspaces remain visible, and private `/tmp` and `/run`
  remain writable without creating corresponding host files;
- read-only CWD exactly `/tmp` is rejected before worker startup;
- hidden runs parents restore only the launch CWD, with sibling/transcript/interior
  contents inaccessible through absolute paths, `..`, and symlinks;
- hidden masks remain read-only even after attempted chmod, while restored CWD
  honors writable/read-only policy and ordinary utilities remain available;
- hidden regular files read as empty through absolute, relative, and symlink
  references, including beneath a restored CWD or private `/tmp`;
- attempts to write after chmod, unlink, rename, or overwrite hidden file mounts
  fail while original host contents and permissions remain unchanged;
- missing hidden targets are silently skipped without creating host placeholders;
  existing targets remain masked, and skipped paths created later on the host can
  become visible until restart;
- permission errors, non-directory ancestors, special files, and symlink
  entries/ancestors fail startup, including dangling links and symlink ancestors
  of missing targets;
- file-mask input descriptors close on worker startup failure, and a Bun-hosted
  executor establishes multiple file masks without waiting on empty JS pipes;
- `/tmp` is writable, private from host `/tmp`, and persistent between calls in
  one Pi process;
- more than four and more than 64 lightweight commands can overlap with independent
  input, output and results; no fixed active/outstanding count rejection;
- pre-launch cancellation prevents execution; active cancellation, timeout,
  overflow, callback/spawn failure preserve peers;
- result/start/retirement races cannot settle twice or affect another request;
- optional timeout starts at successful launch, excludes approval/file/transport
  waits, and remains authoritative through drain;
- quiet uncapped commands do not trigger transport watchdogs, and backpressure
  keeps cancel/close responsive at complete-frame boundaries;
- host pseudo-filesystems and privileged sockets are not exposed;
- TCP and pathname Unix-socket attempts inside and outside the writable CWD
  fail in offline mode;
- host mode reaches a host-loopback listener;
- local mode permits IPv4/IPv6 TCP/UDP loopback while host listeners, named Unix
  sockets and external routes remain unavailable. Only loopback may be up or
  have an IP address, even on kernels that create inactive tunnel devices;
- datagram socket pairs cannot reconnect to host sockets in `none` or `local`,
  with a host-mode positive control; Bun stream-pair child spawning still works;
- a server started in one call is reachable with curl from another under local
  networking, without a lifecycle mode switch;
- post-exit output restarts the 100 ms idle timer; silent inherited pipes release
  the call, completed output cannot corrupt later calls, and timeout/output bounds
  still apply to continuously arriving output;
- individual failures do not remove peer/background servers; final Linux namespace
  shutdown removes remaining descendants, including detached processes;
- `io_uring` cannot reopen socket authority on kernels where setup is otherwise
  permitted;
- sandboxed `link` creation fails while pre-existing hard links remain the
  documented residual risk;
- ambient credential and agent variables are absent;
- Pi- and extension-scoped configured values are absent, while configured sandbox
  values are present and fixed sandbox variables cannot be replaced;
- all seven tools and user shell cross the Bubblewrap boundary;
- `/usr/bin/git` remains visible inside Bubblewrap so repository-local branch,
  status, and diff operations use the ordinary sandboxed Bash path;
- cancellation and process shutdown kill active work and descendants; and
- sandbox startup or execution failure never triggers host execution.

Direct-executor tests separately prove Linux direct execution, host-home path
resolution, ambient-plus-scoped environment construction, direct-argv request
bounds, cancellation/error mapping, and unsupported-platform failure. Config
tests prove direct mode requires explicit host networking. macOS command-profile
tests and native release validation require the declared Homebrew GNU tools or
the selected, pinned native tool bundle;
they never substitute BSD utility semantics.

Linux Git destination tests serve disposable repositories over local smart HTTP
and use the real host runner and Bubblewrap importer with read-only CWD and no
sandbox network. They check default-branch selection when branches share an
object, SHA-256 repositories, empty repositories, missing and detached HEAD,
remote configuration, host staging cleanup and unchanged host workspaces. Import
tests cover chunk and total bounds, descriptor lifetime on cancellation,
concurrent sessions, existing targets, symlinks and directory replacement.
Packaged runtime smoke drives `git_clone` through an offline scripted model and
checks scratch checkout, repeated-target rejection, omitted and explicit host
destinations, and disabled-tool policy. No remote provider or Git service is used.

Host fixtures use a disposable parent with separate `workspace` and
`outside` directories. Tests must never use the repository root or a user's home
directory as a mutation target.

### Package and installation smoke

Smoke coverage builds the distributable package, inspects its manifest and
contents, and installs a fixture release into a disposable prefix. The release
build separately runs the compiled managed executable without contacting a
model provider. Together these checks verify:

- the selected distribution layout and launcher symlink;
- separate client/service archives, the static service executable and ordinary unit;
- that no runtime download, target-side build, Node runtime, wrapper, or
  generation tree is required;
- first-install creation of defaults only for local-source client builds;
- preservation of local policy during ordinary upgrades and rejection of config replacement/removal flags in service builds;
- non-creation, non-replacement, and non-removal of the optional root-managed
  `users.d` and `groups.d` directories;
- rejection of obsolete user/group file/protocol versions and validation of
  scoped environments during service qualification;
- validated, backed-up replacement through `--replace-config`;
- compiled administrative config-path loading and its required `models_file` and
  network mode, required extension selection, and exact dynamic tool policy;
- selected-extension executable prerequisite failure;
- fail-closed missing or invalid administrative files;
- preservation of `PI_CODING_AGENT_DIR` for user state without policy or model
  redirection;
- operation from an extracted package rather than the source installer; and
- clean uninstall or replacement of the disposable prefix.

Build tests also verify strict distribution and external extension manifests,
deterministic static composition, extension inventory/provenance and hashes,
the absence of runtime extension loading, bundled Bubblewrap input digest,
architecture, version, required options, license packaging, installer mode, and
release-manifest consistency.
They verify the `pi-source.lock.json` source-archive checksum, apply
the patch series to a clean temporary Pi 1.11.0 tree, check production adapter types
against the resulting declarations, and run relevant upstream Pi tests. The contract
check verifies option keys and callback compatibility, including nested settings;
negative controls remove or alter declarations in disposable copies to prove it
fails on API drift. Behavioral guarantees remain covered by the Pi integration
tests. Regression coverage includes late worker startup, cancellation with pending
nested cleanup, worker-capacity recovery only after actual exit, resumed tool
selection, ambiguous configured model IDs, raw read-range arguments, and disabled
sharing for every destination. Real Node/Bun worker fixtures observe process exit
from their parent because Bun may omit the child's exit callback.
Retained coverage includes incremental streamed arguments, tool rendering, dialog
stacking, login URL hardening, summary reasoning/authentication and session-file
failure handling. Managed MCP tests check normalized argument snapshots through
approval and dispatch, formats, references and nullable values. Managed worker
tests reject ambient capacity overrides while retaining actual-exit accounting.
Managed model controls reject personal login/logout before prompts, credential
effects or MCP configuration and never read `auth.json`. Tests reject native
provider/OAuth catalogs and confirm that native provider IDs cannot inherit
authentication or models. Offline compatible API dispatch checks preserve the
configured endpoint, key and username header despite hostile ambient SDK values.
Managed argument tests continue rejecting request-key overrides. State-directory and resume tests preserve policy sources,
workspace selection and native restrictions, and cache-default tests retain
streaming mode while honoring explicit global preferences.
Stateless MCP tests prove one-send failures, catalog withdrawal after subscription
termination, and one total setup deadline across a delayed fallback/restart.
Terminal-loss tests abort pending save confirmation, avoid terminal writes, await
cleanup and preserve exit status 129. Service protocol tests admit only the exact
model schema `pi-1.11.0` for bootstrap and policy inspection. Local and service
fixtures reject command expressions in unused image and classifier overrides.
Release checks also prove the configured-only compatible catalog across refreshes,
build and inspect the static
Rust service, and inspect the final Bun application and release archive. The
packaged executable diagnostic also proves that only the administrative model
catalog is exposed. Its offline RPC lifecycle checks create new sessions, resume
same-workspace transcripts, clone/fork, reject a foreign-workspace resume without
discarding the current session, and run `/sandbox` and user Bash after each
transition. They reject all extension errors, including duplicate `session_start`.
Unit tests additionally verify revoked old-runtime access, fresh session grants,
and canonical-path/alias rejection. Upstream patch tests prove rejection before
target settings/resources, before outgoing teardown, and before reload reads.
The startup-maintenance patch tests prove that the generic `beforeRun` hook is
awaited before stdin consumption, theme initialization, and each interface
runner. They verify resolved custom storage from CLI, environment, or settings,
including with `--no-session`, and omission of maintenance for metadata and
authentication exits.
The exact version-probe test requires no policy or working-directory access.
The packaged diagnostic also proves that the forced Pi Sandbox extension is the only Pi
extension. Automatic built-in factories remain disabled; managed MCP and code mode
are composed inside the forced extension only when configured. For configurable builds it selects a temporary policy with `--config`
and an invalid compiled default, proving the chosen TOML and model path appear
in diagnostics. Managed builds must reject `--config` before reading policy.
Both build modes should be exercised when changing configuration selection. A local source archive replaces only the Pi download.

Managed MCP OAuth verification covers three layers.

- `src/mcp/{cli,oauth,runtime}.test.ts` covers server admission, endpoint and
  response limits, approval ordering and cancellation, and one audit intent for
  a 401 refresh retry.
- Pi's `agent-session-mcp-oauth`, `mcp-oauth-refresh`, and `mcp-oauth-store`
  suites use a loopback OAuth server for `/mcp` sign-in and sign-out, token-bound
  session expiry, and credential locking and shutdown.
- `scripts/test/mcp-oauth-smoke.mjs` uses a loopback Broker-style fixture to
  verify login and logout through the compiled managed CLI.

## Dependency advisories

`npm run verify:release` runs the following release checks separately from the
offline tests. They require network access even with a local Pi archive.
`build:release` remains a packaging and integrity check.

- The verifier submits package names and exact versions to the npm registry's
  [bulk advisory endpoint](https://registry.npmjs.org/-/npm/v1/security/advisories/bulk).
  It checks the Sandbox lockfile, the patched Pi workspace and installer
  lockfiles, all Pi example lockfiles and external npm packages from the
  extracted client SBOM. Each request must return the known advisory for
  `semver@7.8.5`, even when the checked inventory is clean. Lockfile checks
  include nested, development and platform-specific packages. The SBOM covers
  bundled packages even when they came from development dependencies.
- Linux verification requires `cargo-audit` (tested with 0.22.2). It fetches
  the [RustSec database](https://github.com/RustSec/advisory-db) and checks
  the full service lockfile, including test dependencies. A separate check
  queries the [crates.io index](https://doc.rust-lang.org/cargo/reference/registry-index.html)
  at `index.crates.io` for each locked crate. Require an available record,
  matching checksum and explicit withdrawal status. Each packaged service
  crate must match an audited version and SHA-256 checksum.
- These checks cover npm and Cargo packages. Review Bun, system libraries,
  native binaries and externally supplied tools separately when qualifying
  the distribution. Keep the dated verification log with the artifact hashes.

A failed lookup, invalid report, vulnerability or Cargo warning blocks
qualification. Fix the dependency and rerun verification. If a finding cannot
be resolved, commit a reviewed exception to
`scripts/checks/advisory-exceptions.json` with the exact `id` (GHSA, RustSec or
`yanked`), package `name`, exact `version`, a nonempty `reason` describing the
risk and mitigation, and `expires` as a UTC date (`YYYY-MM-DD`). Exceptions
stop applying at the start of that day. There is no command-line bypass.

## Local release verification

Linux release testing uses Node.js 24+, stable Bun 1.4.5+, Bubblewrap,
Rust/Cargo 1.85+, cargo-audit and the OpenSSL CLI with EC P-256 and
`req -addext` support for temporary test certificates. The service uses rustls
at runtime. Install Rust 1.85.0 with `rustup toolchain install 1.85.0 --profile minimal`
before verification. The verifier checks all service targets offline with this
minimum compiler in addition to the normal tests on the active toolchain.

macOS release testing runs on
the target architecture with Node.js 24, Bun 1.4.5 or newer stable, and the system prerequisites or
selected native tool bundle. It builds and validates the native archive with
Seatbelt selected by default and qualifies both Seatbelt and explicit direct
execution. Generated artifacts are not committed.

The release builder rejects older or prerelease Bun versions before mutating build
outputs. Qualify trust in the compiled executable: selected custom CA A accepts
its server and rejects CA B even when B is supplied through startup CA environment
variables, and explicit bundled public roots reject the ephemeral private CA.
Include hostile proxy variables and `NODE_TLS_REJECT_UNAUTHORIZED=0`; neither may
change the selected service route or trust. These probes complement Node transport
tests, since the Bun runtime embedded in a release has its own native TLS behavior.

If a test must skip because the developer host lacks Bubblewrap or user
namespaces, the output must explain the missing prerequisite. Release
verification treats such a skip as a failure.

## Tool logging and component inventory checks

Unit and integration coverage verifies strict parent-only logging configuration,
parent logging inheritance, selected tool filtering, target path metadata, bounded command
text, Pi-session correlation, permission decisions, and execution outcomes.
Human shell calls remain excluded. Failure tests require acknowledged intent
before execution and prove that completion-submission failures do not retry
operations. Explicit external input reopens/checks a failed audit session without
replaying events; concurrent old completions and session switches cannot install a
stale handle. Registered commands and native session preflight keep their existing
behavior. Local and service profiles share these ACK gates and recovery state. Service tests exercise kernel peer credentials, bounded protocol
frames, structured single-line datagrams, facilities, and local-submission
acknowledgments without relying on a remote logging service.

Linux verification builds the static Rust service and validates its ordinary systemd
unit and independent installation lifecycle. Release checks apply the pinned-source patch
that disables session sharing and test that the share operation is not invoked.
SBOM tests check component discovery against bundle inputs and copied assets;
release archive inspection verifies the generated inventory is checksummed and
shipped with the matching application.

## Managed MCP and code mode

Machine-ID controls cover symbolic installation validation, expansion after
account override merging, one shared lazy lookup across scopes and MCP, environment
precedence, unsupported/failed lookup and server-local stdio failure. Reader
fixtures check fixed executable/arguments, cleared environment, output/deadline
bounds and strict UUID parsing without committing a real machine identifier.
Native macOS package acceptance must verify host lookup under Node, Bun and
the compiled application without making live provider requests. Literal URLs,
HTTP headers and credential references must remain unexpanded.

Offline fixtures verify administrator-only configuration, credential projection,
path/environment account macros and literal URL query preservation, original-name wildcard policies, bounded
approvals, exact grants, stale-catalog revocation, tool narrowing and session
cleanup. Activation tests cover merged Pi settings, additive and wildcard CLI selection,
registration ceilings, effective TOML disablement, `--no-mcp`,
MCP autoactivation, and stock `on`/`only` presentation. Preference/menu fixtures
verify persistence, immutable managed connections, unavailable servers, save failures,
and revocation on disable/exposure changes. HTTP and stdio transports share policy tests. Patched-source tests cover
bounded HTTP JSON/error/SSE reads, stdio process-group cleanup, inline results,
code VM source/call/output limits, deadlines and awaited nested cancellation.
Test namespace readiness through a slow OAuth session close, replacement,
failure and disablement. Keep tools with provider-incompatible parameter
names out of parent, child and resumed model declarations while checking
their nested authorization and CLI exclusions.
The packaged fixture exercises the compiled application with a local scripted
provider and local MCP servers; it never contacts a live model provider. Project
`.env` files must not redirect session storage through Bun environment autoload.

## Bash command analysis

Analyzer unit tests cover the recognizer, the option engine, every registry
profile with accepted and rejected forms, issue ordering and printable-ASCII
messages, and the execution-context checks with an injected filesystem probe:
`BASH_ENV`, `SHELLOPTS`, `BASHOPTS` and `EXECIGNORE`; `LD_*`, `DYLD_*` and
`GCONV_PATH`, including look-alike names that must not match; non-ASCII input
under C, UTF-8 and other locales; every exported-function form and an exported
`command_not_found_handle`; missing, empty, relative and launch-directory `PATH`
entries, including symlinked entries; missing or non-regular executables;
executables resolving into the launch directory; resolution shared within one
analysis; and `RIPGREP_CONFIG_PATH` and `GREP_OPTIONS`. A known-bypass corpus
must stay unclassified, including brace and glob words (`rg --pre{=,=sh}`,
`find . -de\lete`), line continuation, ANSI-C quoting, `${x@P}`, arithmetic
substitution, assignment prefixes (`PAGER=curl …`), reserved words, GNU
abbreviations (`sort --compress=sh`), `uniq a b` and `uniq a -c`, `sed …e`,
`/dev/tcp` input, descriptors above 2, `&>>`, background `&` and multi-line
pipelines. Recognizer tests additionally reject control characters inside
quotes, invalid Unicode and repeated-slash `/dev/tcp` spellings.

Version 2 additionally tests double-quote escape parity and retained backslashes,
source offsets and quoted descriptor digits, symbolic `cd` prefix grammar, the
mandatory literal-argument gate for every other profile, complete sed program
consumption, and exact integer sleep bounds. Huge sleep values are analyzed
only. File writes, active substitutions, option smuggling, symbolic redirect
targets and environment/function overrides remain negative controls.

The differential integration test
`tests/integration/bash-known-read-only-differential.test.ts` runs every accepted
corpus entry under the real `/bin/bash` with POSIX `sh` stub executables on an
isolated `PATH`. Each stub records its argv, the file type of descriptors 0–2
and every marker it reads from standard input, and writes a unique marker to
standard output and standard error; standard input and input files carry their
own markers. The test predicts from the parse which stages run, their argv and
descriptor types, and where every marker must arrive: a capture file, the stage
reading a pipe, or nowhere for `/dev/null`. This checks stage wiring, capture
routing, discards and duplication in source order without device or inode
numbers, so it runs unchanged on Linux and macOS. It also checks every accepted
input of a seeded generated corpus, and that deliberately wrong predictions
fail. It skips only when `/bin/bash`, `/usr/bin/mktemp`, `/bin/cat` or `/bin/mv`
is missing.

Each stub uses the test runner's Node executable to inspect inherited descriptors
with `fstat`, without redirecting the probe's own streams. On macOS, path-based
`/dev/fd` inspection can intermittently return an incorrect type or `EBADF` for
a live pipe. Direct inspection preserves exact descriptor checks and marker
routing assertions. The generated corpus has a five-minute harness budget to
accommodate per-stage Node startup on slower hosts; its 4,000 inputs and the
ten-second per-command limit are unchanged.

The curated and generated differential corpora include the version 2 forms,
escaped redirect targets, `cd` success/failure branches and pipeline directory
isolation. Deliberately wrong argv and directory predictions must fail.
`tests/integration/bash-read-only-native.test.ts` also runs the actual `cd`
builtin with HOME containing spaces, glob characters, shell-looking text,
leading dashes, empty and unset values. Expected directory and relative-file
results are independent of the production analyzer; marker files must not be
created by HOME contents. Actual sed runs compare synthetic range output with
fixed expected text for every admitted escape shape, and actual sleep runs use
only zero and one second.

`src/permissions/known-read-only-docs.test.ts` fails when the generated command
table in [configuration](configuration.md#known-read-only-command-registry)
differs from the registry, and when Prettier would change the generated block.
Regenerate the table with:

```sh
PI_SANDBOX_UPDATE_DOCS=1 npx vitest run src/permissions/known-read-only-docs.test.ts
```

The real-Bubblewrap end-to-end suite runs the real analyzer, constructed as the
managed runtime does, through the managed extension: with main `deny` and class
`allow`, `ls | head` runs without a prompt and `touch x` is denied with
not-a-known-read-only feedback; with main `ask` and class `ask`/`offer`, a
class-scoped session grant covers later known read-only commands but not an
unclassified command.
Both policies exercise escaped grep patterns, sed regex ranges, sleep and
`cd ~/`; the latter must use Bubblewrap's private HOME. Native Seatbelt tests
exercise its actual scratch HOME without resolving it during classification.

Managed integration tests prove:

- strict parsing of `[tools.bash.known_read_only]`, rejection under other tools,
  every validation rule and its message, and the read-tool precondition on both
  the base policy and the effective policy after account overrides;
- strict service-response parsing, rejection of unnormalized class policies, and
  wholesale Bash replacement including an absent class policy;
- the join, request binding of the class into the frozen fingerprint, scoped
  session grants, revisions that include class policies, and prompt labels;
- analysis of the exact executed snapshot, including nested code-mode Bash
  calls, no analysis without a class policy or for user `!`, fail-closed
  handling of analyzer exceptions and malformed results, denial feedback bounded
  to 512 bytes, and startup refusal without an analyzer;
- per-backend execution contexts that match the environments the executors
  construct;
- paired audit fields only on Bash decision events, with versions bounded to the
  service's range; and
- `/sandbox policy` class rows, grants, registry version and command names,
  with output unchanged when no class policy is configured.

Broker tests cover per-file class validation, the class join across matching
rules, and normalization for every main and class combination. Collector tests
accept and forward the paired fields on Bash decision events and reject
unpaired, misplaced, non-Bash, zero or out-of-range values.

Version 2's analyzer and native utility tests passed on macOS 15.7.4 x86_64
with stock Bash 3.2.57 and system sed/sleep. The historical evidence below
qualifies version 1. A first native run on macOS
26.7.1 with `/bin/bash` 3.2.57 passed the analyzer unit tests and probed every
registry option spelling (946 generic and 164 `find` cases) against the
utilities resolved by both the packaged Seatbelt system `PATH` and the selected
tool-bundle prefix, without finding an accepted option that writes files, runs
programs or locks. Its differential run
failed only in the earlier identity-based harness: `/dev/fd` reports a synthetic
device, and the two ends of a pipe report different inodes. The portable
marker-based harness above replaces it and passed natively at `1750997`,
including every accepted input of the seeded generated corpus. Stubs write each
marker in its own subshell, because Bash 3.2 `printf` otherwise keeps a failed
broken-pipe write buffered and later flushes it to standard error. The
Apple `cat` Unix-domain socket fallback is recorded as a residual risk in
[security](security.md#parser-and-shell-differentials).

### Administrator command sets

Require strict main-only config tests for field names, IDs, executable/builtin
separation, exact flags, enumerated values, operand ranges and all size bounds.
Cover strict `{ any_literal = true }` tables, rejection of false/scalar/extra-key
forms, exact literal `"*"`/`"string"` enum values, and deeply frozen tagged predicates.
Cover string/list alternatives, duplicate and malformed paths, exact decoded
spelling without inferred aliases, quoted path spaces, and absolute builtin-named
files requiring actual executable checks. Explicit paths bypass PATH lookup while
retaining shell, loader, known-program environment and namespace-placement checks.
Matcher controls cover omitted, repeated, abbreviated, clustered, attached and
misordered options; option-like operands; literal quoting and unsupported shell
expansions. Preserve context/environment gates, including those for custom forms
of known registry commands.
Repeated value-taking options must validate every occurrence, while duplicate
zero-value flags still fail. Test empty values, dash-leading values, `--` consumed
as data, missing final values, long equals forms, tilde/variable/substitution/glob
fallback, and the whole-command bound without a per-literal 256-byte cap. A consumed
value spelling an environment-bypass flag must not count as that flag.

Policy and managed-extension tests must cover custom-only and mixed pipelines,
whole-call fallback before dispatch, effective built-in allow requirements, deny
exceptions and disabled precedence. Confirm no custom session grant, ordinary
fallback prompt wording, deep-frozen rule/stage snapshots and fingerprint v3.
Option predicate changes must invalidate grants; option data must not enter stage
coverage. Diagnostics show authored enum/any-literal forms rather than internal tags.
Direct evidence tests exercise the 256-stage/64-ID bounds, malformed or duplicate
IDs, missing custom matches, and oversized-result fallback to ordinary policy.
Broker tests retain main definitions across overrides and reject command-set
definitions in rule/wire inputs. Audit client and service tests require API 1,
record schema 7, separate configured-command IDs and strict older-wire rejection.

`tests/integration/bash-command-sets.test.ts` compares real Bash argv and pipeline
behavior with the declared shapes using an owned offline executable; injection
controls must leave sentinel paths absent. The real Bubblewrap cases in
`tests/e2e/fake-pi-tool-flow.test.ts` qualify a custom executable, mixed built-in
coverage, pre-dispatch fallback and disabled-tool omission. These controls do not
certify arbitrary administrator-selected utilities as read-only.

PATH-prepend tests must cover main-only admission, syntax-only installation,
ordered canonical snapshots, canonical duplicate/missing/non-directory failures,
writable-CWD and private/hidden/denied placement, and rebinding before startup.
Verify bundle-first precedence and identical executor/analyzer environments for
all backends. Real Bubblewrap coverage must invoke a configured helper through
both basename and absolute path and retain fixed typed-tool executable selection.
Ordinary package checks must preserve omitted-option behavior and reject the
managed-only setting in standalone JSON.

## Private-file saving

Export tests cover main-only admission with writable and read-only CWD, direct-backend rejection, TUI-only
entry, selection/hidden-entry semantics, cancellation, manifest validation and bounded
inventory. Host publisher tests use disposable destinations and prove explicit conflict
review, writable-CWD destinations, private scratch exclusion, hard-link alias safety, observed symlink/type rejection, late conflicts, source changes,
partial results and audit failure before and after publication. Reader tests exercise
paging, bounded pulls, invalid names, source identity changes, special files and
root/path substitution. Real backend and shipped-source smoke coverage must prove
that CWD writes follow each configured writable/read-only setting and that private
files can still be exported through the worker or confined reader in both modes.
Native Seatbelt checks must open the reader under Node and Bun, verify fresh
export roots remain empty, and preserve user scratch files across repeated probes.
Retain the bounded-reader, denied-source and cancellation controls. Concurrency
tests cover observed checks and the accepted host publication race; they must not
claim background-process exclusion or durable destination integrity.
Seatbelt native tests must run
on each supported macOS architecture before release qualification; Linux tests cannot
establish its native enforcement or packaged reader behavior.
