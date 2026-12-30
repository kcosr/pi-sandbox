# Architecture

## Reusable package and managed composition

`packages/sandbox-extension` contains the filesystem/shell tool adapters,
Bubblewrap, Seatbelt and direct executors and worker assets. `packages/git-extension`
contains the reusable clone implementation and its standard Pi entry point.
`packages/subagents-extension` contains a reusable in-process Pi SDK task runner,
its ordinary Pi entry point and its TUI/RPC presentation. The managed host in
`src/subagents` supplies child sessions with application-owned tools and models.
Each package installs independently. The managed application keeps its permission
engine and approval UI in `src/permissions`, together with administrator TOML,
identity resolution, admitted MCP connections, model restrictions and audit.

The sandbox factory accepts a required authorization callback over neutral,
normalized immutable arguments and the actual invocation signal. The managed
adapter constructs its private approval request, evaluates policy and awaits audit
before execution. The public executor interface describes command execution,
working directory, command paths, probing and cleanup; it does not name a backend.
Applications can supply their own executor. The managed application separately
selects Bubblewrap, Seatbelt or direct execution and owns its audit metadata. The sandbox executes the same canonical JSON snapshot that was
approved. Branding, fingerprints and approval UI remain internal; no event-bus
permission provider or extension hook ordering is involved.

Standalone sandbox configuration version 6 describes execution only. Its entry
supplies an explicit no-op authorization callback; it does not supply managed
approvals. It owns one backend per Pi process across conversation replacement;
quit or explicit reload closes it. Background descendants may survive command completion. User `!` shell retains the independent `userBash` choice.

The Git package has one clone core. Its normal Pi entry reads explicit standalone
JSON and owns a bounded host executor; its programmatic factory borrows an
executor. The application-owned managed Git descriptor delegates to that core,
while the existing managed wrapper authorizes immutable arguments and records
audits. Managed TOML, scoped environment and host-executor lifecycle stay in the
application. The standalone artifact bundles the existing host runner at build
time and requires no installed sandbox package.

Standard Pi registration remains subject to stock conflict rules: first extension
in runner order providing a tool name wins, and user-shell dispatch stops at its
first handler. Our sandbox and Git tools have disjoint names. Arbitrary managed
extension loading is not added; the existing managed/`pi-tool` composition remains.

When Bubblewrap is selected, ordinary Pi starts its worker through a packaged
JavaScript entry and an explicitly configured Node/Bun runtime. Managed Pi uses
its compiled internal-worker entry. These are two launch forms for the same
implementation, not separate executors or a new monitoring service. Seatbelt and
direct execution launch commands without a Bubblewrap worker.

## Boundary placement

Pi Sandbox deliberately keeps the stock Pi process on the host. Pi owns the
terminal UI, provider credentials, provider traffic, and session state. The
compiled Pi Sandbox extension owns tool presentation, approval, and process
lifecycle. Each allowed built-in operation runs through the
administrator-selected Bubblewrap, Seatbelt or direct backend. When Bubblewrap
is selected, one worker lives for the `pi-sandbox` process.

```text
trusted host
  build-selected administrative source
    -> local policy/catalog files, or unified concurrent service (Unix/HTTPS)
  optional audit connection to the same service protocol
  prebuilt Bun pi-sandbox executable
    pinned, minimally patched Pi runtime
      forced inline Pi Sandbox extension
        compiled extension registry
        model-tool policy and approval UI
        bounded direct-argv host executor
        selected built-in executor
          -> Bubblewrap process-lifetime worker and framed pipe IPC (Linux)
          -> or independent Seatbelt-policy children (macOS)
          -> or bounded direct host child (Linux/macOS)
```

Allowing a tool call never delegates to Pi's stock host implementation. The
extension supplies seven replacement tools and maps the exact approved request to a
fixed direct executable invocation through the selected backend. User `!`
shell commands follow the same route. Administratively selected
managed-extension tools may instead declare host execution. Those tools still use the same policy and
approval machinery, but run only their fixed executable and argument shape as
the invoking user outside the selected sandbox boundary.

## Managed MCP and code mode

The forced extension composes Pi's patched MCP and code-mode factories only from
administrator policy. Code mode executes bounded JavaScript in Pi's QuickJS WASM
worker with tool bridges and session store; it has no Node, filesystem, process,
network or provider-model API. Every nested tool uses the same wrapped execution
and approval path as a direct invocation. Code mode has a feature switch, not an
additional approval subject. It controls availability; normal Pi settings and CLI
selection control activation, including automatic activation from MCP exposure.

MCP servers use Pi's existing Streamable HTTP and stdio transports on the host.
Admitted servers may negotiate the stateless MCP revision `2026-07-28`; setup,
including a fallback and one stdio restart, shares a 30-second deadline. Managed
clients require a fresh invocation for header, input, or extension-result
negotiation. A standards-compliant OAuth 401 can receive one retry after
refreshing the same grant within the original approval and audit intent.
Managed clients refresh the catalog after the first subscription acknowledgment to
cover changes during setup. Malformed stateless tool responses, subscription
failure and termination also withdraw the catalog.
The main TOML owns endpoints, commands, credential mappings, default exposure, and ordered
per-server wildcard policies. The service combines explicit
enabled flags with true winning and preserves each matching file as an approval
policy layer. Resolve each layer’s first rule/default, join complete pairs with
least restrictive wins, and overlay the global invocation policy. Global audit
remains unchanged; a policy-only layer never implies enabled. The application rejects
unknown matching server IDs and rechecks the code-mode exposure dependency.
The stock MCP menu changes enabled/exposure preferences for admitted servers and
signs in and out of administrator-selected OAuth servers. User `mcp.json`
holds presentation preferences. Pi stores grants in `mcp-auth.json`.
Managed `mcp login` and `mcp logout` resolve effective policy and exit before
operational startup. HTTP
headers and stdio environment values are explicit projections of a startup
snapshot; stdio does not inherit the complete host environment. Account macros
can personalize configured paths and environment values. MCP URLs remain literal.
An effectively disabled server skips its identity, credential-reference,
executable, and transport work; independent Pi environment configuration still
applies. Saved preferences cannot enable it. Administrative changes require a
process restart, and macOS retains main-policy-only admission.

Each logical session owns its MCP connections and admitted catalog. Whole-catalog
validation precedes publication. Wrappers retain typed original server/tool
identity and a revision; changed catalogs and disconnects revoke pending
approvals and affected grants. Static and dynamic subjects share one policy
engine, prompt mutex and grant store. Hidden/withdrawn tool references cannot
execute. User tool selections also apply to late registrations.

Code mode and MCP have bounded source, output, catalog, concurrency and duration
limits. Tool calls are never automatically replayed after transport failures.
Shutdown closes admission, cancels scripts and calls, reaps owned stdio process
groups, and awaits local cleanup before ending audit identity. The process-owned
execution backend remains available for the next logical session. Results stay
inline; no host temporary output files are presented as sandbox-readable paths.

## RPC and session lifecycle

### Subagent sessions

When enabled by main policy, five model-only tools (`spawn_agent`, `steer_agent`,
`cancel_agent`, `resume_agent`, `inspect_agent`) delegate bounded work. Every child
has a separate SDK conversation and transcript, with the parent's current model
and reasoning setting captured at spawn or resume. Children share the launch
workspace and execution backend. They cannot delegate recursively. There are no
child RPC processes or extra execution services. An RPC parent and an interactive
parent use the same child-session implementation.

The generic runner owns admission, state, progress, result delivery and cancellation.
Its standalone host optionally forwards extended children's select, confirm and
input dialogs through the live parent UI; `forwardDialogs` defaults to false.
Inherited extensions can query their owning child and task identities through a
private per-session event bus before startup, independently of UI forwarding.
The [package contract](../packages/subagents-extension/README.md#child-session-context)
defines the public query and lifecycle. These capabilities require no Pi patches.
The managed host supplies only live, wrapped tools, the administrative model
runtime and a child-local Code Mode registry. It excludes all stock Pi tools.
Standard children use admitted read/bash/edit/write tools; extended children also
use the parent's admitted extension and MCP tools. A stale or withdrawn definition
fails before dispatch. Child execution retains its actual child context while
the root owns approval dialogs, grants, audit identity and shared resources.

All children share the parent's in-memory approval engine. A remembered choice
applies in both directions across that logical session, with the existing subject,
command-class and catalog-revision boundaries. Child identity annotates the dialog
and audit event; it is not part of the grant key. A new parent session clears grants.

The runner reserves concurrent capacity and a spawn allowance before asynchronous
startup. Accepted new spawns consume the total even when startup fails. Resumes
consume concurrent capacity but no additional total allowance. Completion or cancellation releases only concurrent capacity. A child still
stopping holds its slot until its SDK session settles and is disposed. Cancellation
does not undo file changes. Shutdown disarms callbacks and attempts to settle
children before the parent releases shared resources. Interactive export checks
first quiesce child work. If stopping or cleanup cannot finish, interactive quit
offers an explicit exit without saving; it never inventories or copies unsettled
private files. When saving is not admitted, the confirmation simply offers to exit
anyway. Escape or keeping the session open cancels that exit; signals interrupt
the confirmation and continue process cleanup.

Aborting the parent run suppresses automatic result delivery for **all existing
children**, including children still running. It does not cancel their work.
Inspect their status and results in `/subagents`, and explicitly cancel a task there
when needed. Children created after that abort can deliver results normally.

Cancelling through `/subagents` or its RPC observation command preserves a single
parent notification after the subagent actually settles. It identifies the user's
cancellation and tells the parent not to restart that work automatically.
Cancellation through the model's `cancel_agent` tool suppresses that notification
because the tool already returns the cancellation result. User cancellation does
not rearm notifications suppressed by parent abort or shutdown.

After the first accepted spawn, a compact `Subagents active/capacity` indicator appears.
Managed Pi places extension status beside the native footer stats when it fits,
using a separate status row on narrow terminals. The indicator uses the current
theme; approval prompts take focus and detailed status stays in `/subagents`.
`/subagents` opens a modal selectable list with quota totals and a bounded
read-only preview with Markdown-rendered agent output; arrows navigate,
Enter opens a preview, Escape returns or closes, and `c` requests cancellation.
An approval dismisses the preview to take focus. The ordinary package provides the
same view without managed approvals. RPC clients use the versioned observation
command documented in the [package README](../packages/subagents-extension/README.md).
Observation entries do not become model messages; completion results do.

Automatic final reports have a 16 KiB total message budget. Longer reports include
an explicit truncation notice with an `inspect_agent` result-view cursor for the
missing text. The default inspection remains a compact status/activity preview;
`view: "result"` returns saved answer text in bounded pages without rerunning work
or changing callback delivery. Full reports up to 16 MiB are stored per task
alongside the child transcript. A larger report or failed report-file write is
explicitly unavailable, preserving the child's execution outcome and bounded
preview. State-manifest and lifecycle failures still fail the operation. See the
[package report contract](../packages/subagents-extension/README.md#final-reports)
for pagination and failure behavior. Report inspection uses the same admitted
`tools.subagents` policy as the other management operations.

Spawn-only quotas use version-2 subagent state and `pi-subagents:spawn` parent
journal entries. Earlier development version-1 state is rejected during session
initialization, leaving managed tools unavailable; start a new parent conversation.
Old `pi-subagents:attempt` journal entries do not contribute to quota recovery.

### Parent replacement

The same managed executable accepts Pi's `--mode rpc`. A supervisor selects its
workspace using the operating-system CWD when spawning the process; Sandbox
adds no CWD flag or RPC parameter. The canonical launch path, effective policy,
and executor remain fixed for that process. Pi session creation, resume,
fork/clone, import, and reload must retain exactly that canonical CWD. A different
workspace requires a new process. Alternate spellings and symlink aliases are
rejected even when they resolve to the same directory, because Pi also discovers
ancestor instructions using the supplied path.

The generic Pi workspace admission hook runs before a target's settings or
resources are loaded and, for replacement, before the healthy outgoing runtime
is invalidated. Each replacement binds the new extension runtime exactly once.
Shutdown clears outgoing approval grants and ends its audit session; the new
runtime starts with fresh grants and audit identity while retaining the same
process-owned executor. An accidental duplicate start disables that extension
runtime's tool and shell access instead of reinitializing policy.

An exact `--version` request reports the pinned Pi version without loading policy,
probing an executor, or selecting a workspace. Argument and root-user validation
still run. This lets supervisors probe the executable from their own directory
before spawning an actual worker in its requested workspace.

## Session maintenance

The main TOML's required `[sessions].retention_days` controls host-side Pi
conversation retention. The private entry point supplies the generic awaited
Pi `beforeRun` hook introduced by patch `0001-managed-runtime.patch`.
After session selection and metadata-only exits, this hook receives the
resolved interface mode, session manager, and optional effective custom session
directory. It finishes before stdin consumption, theme initialization, or any
TUI, print, JSON, or RPC runner starts. Retention policy remains in Pi Sandbox,
outside the upstream hook.

With retention enabled, startup touches the selected session's modification
time, excludes it from deletion, and checks a small per-storage-root attempt
record under the agent directory. A due sweep streams one level of workspace
directories for default storage or one flat custom directory. It checks file
metadata in bounded concurrent batches and reads only a bounded header for expired regular JSONL candidates;
it never parses transcript bodies. The sweep is awaited and normally runs once
per 24 hours, with a delayed progress message only for interactive mode. A
retention-policy change makes it due immediately. Recording the attempt before
scanning limits repeated startup work after an error or interruption.

Logical session activation also refreshes modification time through the forced
extension's session-start callback. All maintenance failures are nonfatal and
silent. Duplicate concurrent sweeps are tolerated without locks or a process
registry. Disabling retention skips both sweeping and timestamp updates. This
maintenance is independent of host-managed audit-log retention.

Managed child transcripts and bounded preview records use the same retention
age. The shared store resolves its parent-session directory before deriving
ownership, state and transcript paths, so aliased user-state directories share
one identity across creation, resume and retention. Their daily pass streams the
shallow child-root directory and selects at most 4096 roots in name order,
resuming from a persisted cursor on the next due
pass. Memory and the roots receiving metadata checks, state reads and cleanup
are bounded; listing the root directory is streamed in full. This prevents an
accumulating set of retained roots from starving later transcripts. The current
parent, owned roots and recently updated state are protected. Cleanup preserves
the small spawn-count ledger even after deleting transcripts, so retention
never refunds a charged task allowance.

## Managed application and administrative snapshot

The installed application is one prebuilt Bun executable. Its private entry
point rejects an effective root UID before Pi starts, captures the canonical
launch CWD, validates administrative configuration, probes the selected
executor, filters caller arguments, and calls Pi's `main()` API. The Pi Sandbox
extension and a build-selected set of managed extension modules are compiled
into the same executable. Pi still receives
exactly one forced inline Pi Sandbox extension factory; managed modules
register through Pi Sandbox's restricted extension API rather than receiving
Pi's extension API directly.

The build-selected distribution manifest lists every extension manifest and
the platform installation layout. Extension source may live in another
repository. Release composition emits static imports, so there is no runtime
module path, discovery, dynamic import, or package installation. The default
public distribution selects Git; another distribution can select any desired
combination.
The compiled catalog validates extension API versions, identifiers, semantic
versions, tool schemas, and collisions before administrative configuration is
admitted. The root configuration selects a subset of that immutable catalog.

The private entry point always disables extension discovery and Pi's built-in
extension factories. It excludes all stock tool definitions from the session
registry, including unsupported upstream tools such as `powershell`. Registry
refreshes and session recreation preserve that exclusion. It rejects arguments
and commands that could load executable extension code or manage packages.
Skills and user tool-selection options remain available: they may provide
instructions or narrow the visible catalog, but all executable tool authority
still comes from the forced extension.

Distribution schema 4 fixes either a service endpoint or a local-file source per
platform. Service builds obtain one authenticated bootstrap over Unix (Linux) or
HTTPS (Linux/macOS). Local builds read `config_dir/config.toml` and its absolute
`models_file`; a leading `--config FILE` is accepted only when the local descriptor
compiles `allow_config_override = true`. Neither profile can switch sources at
runtime. Missing or invalid inputs fail without a cache or fallback.

Both sources normalize to authored policy, joined account overrides, resolved
scoped environment and a parsed model object. Main schema 18 separates common
defaults and mode overlays from complete runtime policy. The client validates
all authored entries and every composed mode, including disallowed definitions,
before selecting one. Common settings need not be launchable alone. Current
platform guards run before selection and again after remaining account overrides.

Service builds use the concurrent Rust daemon's listener policy and optional
version-12 account rules. Unix requests use kernel peer credentials and bounded
host account/group lookup. HTTPS uses authenticated username assertions with the
explicit limitations in [managed service](managed-service.md). Unix or mixed listeners
require root; HTTPS-only services may run under an unprivileged account with
protected account-owned inputs. Client service authentication is unchanged. Local builds have
empty account overrides and no rule-directory discovery. Matching explicit rule
grants join before replacing defaults; conflicting backend, catalog or scoped
environment values fail. Workspace access/default overrides select the composed
mode before remaining invocation/execution/MCP overrides apply once.

One captured model object and expanded Pi environment feed the managed model
runtime, which omits built-in, personal-file and downloaded catalog sources.
Only explicit `openai-completions` and `openai-responses` connections are admitted;
native provider catalogs and authentication are not inherited. Model auth resolves
only the captured Pi values, without shell-key or command-expression fallback.
Personal model credentials and login are unsupported. Ordinary Pi consumers retain
their own model authentication. `PI_CODING_AGENT_DIR` selects sessions, settings and
other user state, never administrative sources or model credentials. See [models and authentication](models.md).

The effective sandbox environment reaches the cleared confined backend or overlays
ordinary direct-command environment. Extension scopes reach only their named
compiled extensions. Policy, models and managed environment remain fixed across
logical session changes, executor recreation and managed children.

Mode overlays change only CWD writability, exports, and complete Bash/write/edit
invocation entries. Main `audit.tools` is normalized into existing effective tool
audit flags, so policy engines, executors and audit transport receive complete
policy without knowing the authored overlay shape. A supplied Bash entry replaces
its class and command-set exceptions as well. Command-set IDs must describe the
same normalized rule wherever reused within one main snapshot.

`--list-workspace-modes` performs main validation and authenticated mode-access
resolution, then prints only permitted names/descriptions and the default. It
does not load models, resolve any secret-file references, create sessions,
connect MCP or construct executors. Service builds use `policy_inspect`; local
builds use source-only loading. Neither inspection path supplies a runtime bootstrap. Selection and listing are process launch operations, not Pi interface
modes. The selected mode and final policy remain fixed across conversation
replacement, reload, executor recreation and managed children; a new process
resolves them again. `/sandbox` displays metadata and final behavior without
adding mode labels to the model environment prompt or automatic startup output.

Before applying the effective environment or starting executors, operational
startup expands bare `~`, leading `~/`, and account macros in configured scoped
environment values and hidden/denied paths using the invoking effective OS account.
Expansion follows account override resolution and is independent of `$HOME` and CWD.
Expanded values retain the existing environment bounds and filesystem checks.
Offline installation validation checks syntax without expanding the installer's home.

Managed Bubblewrap and Seatbelt system-prompt context distinguishes the executor's
tool home from the invoking account's home. It states effective CWD write access,
directs scratch scripts and build output into a new tool-home subdirectory, and
explains scratch lifetime across conversation switches and process exit. Read-only
workspaces are source inputs; generated deliverables belong in the tool home and
their paths should be reported. The user-only save command is not advertised to
the agent. Direct execution adds no home note
and does not request the optional account-home context. Optional account-home
context uses the same trusted OS
identity lookup before scoped environment changes and is qualified by the
effective filesystem policy. Failure to obtain optional home context omits that
hint; identity macros still retain their required-lookup failure behavior.
Neither the prompt note nor tool-card presentation changes path execution or
access. Reusable file-tool renderers preserve absolute paths and label explicit
tool-home arguments without resolving them against the host or a later executor.

The reusable sandbox factory composes the pinned Pi tool definitions with local
execution and path-call renderers. It retains upstream schemas, argument
preparation, result renderers and shared helpers such as image resizing, subject
to explicit managed overrides. Upstream improvements to those retained parts
arrive with a Pi upgrade; changes to stock execution or overridden previews need
separate review and adaptation. No call preview reads host target files before
authorization.

The distribution fixes the source descriptor, libexec directory, launcher,
Linux Bubblewrap provider and optional native tool bundle at build time. System
providers name unmanaged absolute executables; verified bundled tools resolve
beneath the installed libexec directory. Keeping a canonical launcher does not
constitute access control against the logged-in user. Client archives contain no
service executable or unit; the Linux daemon has its own package.

Operational startup rejects effective UID 0. Local offline installation/backend
validation and wire-fixture validation do not start Pi or an executor. Service
`--validate-service` is a live non-root operation; candidate skill validation uses
the invoking account without binding an operational CWD. Exact `--version` stays
offline, while help validates administrative policy and selected-mode context.

## Shared skill discovery

Main-policy `skills.directories` is carried unchanged through identity merging
and validated at operational startup. The managed entry point passes those roots
through Pi's generic `defaultSkillPaths` option to each runtime and resource
loader, including session recreation. Pi's package manager uses native recursive
skill collection and user settings filters, with default roots ranked after
ordinary resources. The loader appends enabled defaults after explicit CLI skill
paths, preserving personal name precedence and `--no-skills`.

The optional distribution `skills_source` only supplies packaged files. Runtime
discovery still requires the installed root in main policy. No account rule,
package installation machinery, user extension factory or resource-discovery
hook is added. Shared resources use ordinary user-scope source presentation.

## Tool catalog and approvals

The extension registers only configured, non-disabled model tools. The exact
catalog is the seven replacement tools plus every tool contributed by selected
compiled extensions. Immediately before execution it creates a stable snapshot
of the final tool input, obtains the configured policy decision, and maps that
same snapshot to either a sandbox request or the managed extension's fixed host
request.

When the effective Bash policy has a `known_read_only` class policy, the
managed adapter first analyzes that snapshot's command with an analyzer created
at startup for the selected backend's execution context. The resulting class is
bound into the frozen approval request and its fingerprint, and the generic
policy engine evaluates known read-only requests against the class policy and
all others against the main policy. Classification never changes the executed
request. See [configuration](configuration.md#known-read-only-bash-commands).

Approval presentation and execution authority are separate:

- policy decides whether a request may run;
- the selected execution boundary decides what an allowed request can reach.

An approval cannot add a mount, change the operation being executed, or switch
a tool between configured execution backends. It cannot alter the admitted scoped
environment or enable networking. Host tools intentionally retain the invoking
user's host authority subject to their compiled environment policy as described
below. Prompt errors, loss of interactive UI, and cancellation deny the
request.

## Managed host tools

Managed host tools exist for small, explicitly compiled operations that need
the invoking user's ordinary host identity. They run with the captured launch
CWD and a separately constructed environment for each selected extension.
Most of the ordinary ambient host environment remains available. An extension
declares the managed variable names it accepts, the exact inherited names or
prefixes it removes, and any fixed values it applies. Broker values under
`environment.extensions.<id>` can populate only names declared by that
extension. Pi-scoped values and variables declared by other extensions are
removed, so one extension does not receive another extension's managed
identity. The central host executor uses an absolute executable, direct
argument vector, bounded standard input, duration, and output; it never invokes
a shell. Cancellation, timeout, output overflow, shutdown, or process-start
failure terminates the command process group and fails the operation. Host
tools are outside the selected sandbox and therefore outside its filesystem,
network and process restrictions.

Managed-extension API version 3 lets each tool provide a short call summary.
The central Pi Sandbox adapter validates and bounds that plain-text summary and
renders it inside Pi's normal tool card; extensions do not receive Pi's TUI or
theme APIs. A formatter must select only the identifying fields that are useful
before approval and omit payloads or credentials.

The Git managed extension exposes only `git_clone({ repository })`. It validates
the administrator's exact host and scheme allowlists and derives one child name
from the repository basename. Main-only `extensions.git.destination` defaults
to `host_cwd`, which executes:

```text
/usr/bin/git clone -- <repository> <derived-absolute-child>
```

The model cannot select a target directory or Git options. After cloning,
ordinary Git remains available to Bash. In Bubblewrap mode the host root is
read-only and CWD access follows `filesystem.cwd_writable`; in direct mode Git
has the current user's ordinary host authority. Bash can run repository-local
commands through the selected backend, but commands that require host writes
fail when the CWD is read-only. The `host_cwd` clone remains a host operation
and is unaffected by Bubblewrap or Seatbelt filesystem settings.
The normal tool card shows the submitted repository locator.

The optional `sandbox_home` destination is Linux Bubblewrap-only. Host Git
fetches a bare repository and creates a bundle in private verified `/dev/shm`
storage. A generic import capability transfers bounded chunks over the existing
worker connection into an unlinked file held open by the worker. Git then reads
that sandbox-local descriptor and checks out into a newly reserved directory
under `<sandbox HOME>/repos`. Descriptor-anchored directory traversal rejects
existing targets and observed symlink substitutions. The reusable Git package
owns repository semantics; the sandbox package owns transport and scratch
descriptors; the managed application owns admission, approval and audit. Import
is separate from the public command executor and is never registered as a model
tool. No helper process, mount sharing, or additional sandbox network authority
is introduced. Failed checkouts may leave partial directories for explicit
cleanup. The audit boundary remains `host` because acquisition retains host
authority, while its path identifies the actual sandbox checkout.

The Git host and scheme allowlists validate only the submitted repository
locator. The compiled Git environment neutralizes Git URL-rewrite and prompt
configuration, but SSH configuration, DNS, proxies, and redirects may still
affect the contacted destination. The locator allowlist is not egress
filtering.

Two extension kinds are supported. A `managed` extension uses Pi Sandbox's
small host-command API and gets its declared scoped environment, executable
checks, bounded process lifecycle, and optional call-summary renderer. A
`pi-tool` extension is an ordinary Pi extension factory restricted at startup
to `registerTool` and `exec`; its declared tool names must exactly match its
registrations. Pi Sandbox wraps those tools with the same allow/ask/deny/
disabled policy. Standard Pi tool extensions are trusted compiled code and may
exercise host authority internally, so they do not receive the containment
guarantees of the managed API merely by being policy-wrapped.

User `!` shell bypasses model-tool approval because the user invoked it
directly. It uses the selected built-in executor and is never advertised to the
model. Direct mode is configured up front; it is not a fallback.

## Direct executor

Direct mode runs each approved built-in request as a bounded, detached process
group in the captured launch CWD. It preserves the ordinary user environment,
overlays the effective `environment.sandbox` values, and resolves `~` against
the user's real home. The same direct-argument validation, input/output limits,
timeouts, cancellation, and descendant cleanup used for managed host commands
apply. There is no mount, PID, network, seccomp, or filesystem containment.

Linux uses the distribution's fixed GNU utility paths. macOS direct mode
resolves a declared Homebrew GNU command profile (coreutils, findutils,
and grep) plus system Bash, `sh`, and `file`, and fails startup if any command is
missing. This preserves one typed-tool implementation instead of silently
changing semantics between GNU and BSD utilities.

An optional build-only tool inventory replaces selected command paths with
verified packaged executables and their dependent libraries. Shared executor
constructors accept trusted `toolBundle: { root, commands }` metadata and retain
the backend-neutral public executor interface. Managed metadata derives from
the executable's real directory; standalone metadata derives from its package.
No runtime policy or environment field selects a bundle. Unselected command
names keep their existing system paths. Selected host `fd` and `rg` use the
pinned Pi build seam before its cache or PATH search.

## Seatbelt executor

The macOS packaged `seatbelt` backend uses the fixed system `/usr/bin/sandbox-exec`
launcher. The same seven-tool factory and user shell adapter supply direct argv,
bounded input/output, cancellation and output callbacks through the backend-neutral
executor. It uses the existing macOS GNU command profile or selected bundled commands. The host application,
provider traffic, MCP and managed host tools remain outside this policy.

Seatbelt shares host namespaces. Ordinary host files are readable and read-only;
`cwd_writable` permits writes under the canonical launch directory. An executor-owned
real host scratch directory supplies HOME, TMPDIR and runtime state. Literal `/tmp`
is not private, and scratch writes are host writes. Main-policy `denied_paths`
denies access to existing canonical files and directories without mounting empty
replacements. Missing targets are skipped at startup and may be accessible if
created later. Symlink components, non-directory ancestors, special files and
permission errors fail startup. A denied ancestor restores only the CWD subtree, then
applies explicit interior denials. Equal-CWD denial is rejected. Startup rejects
contradictory grants and unavailable prerequisites without direct fallback.

Networking accepts `none` or `host`; `local` is rejected because private loopback
is unavailable. Commands run independently without a backend concurrency ceiling. Process-group termination and scratch cleanup are best effort.
Ordinary foreground completion may leave background descendants alive, even in
the same process group. Failure/cancellation/close attempts signal the process
group only while the direct child is active; detached descendants can escape
these attempts. Survivors keep the original filesystem and network grants,
including after close or owner death. There is
no supervisor, process namespace, parent-death guarantee or grant revocation.
Logical session replacement retains the executor and its fixed policy; ending a
session does not revoke grants already inherited by descendants.

## Bubblewrap worker

The host starts one hidden worker mode of the same compiled executable inside
the build-selected system or bundled Bubblewrap executable. That boundary has private user, PID, IPC, UTS, and cgroup namespaces;
the effective policy selects a private or shared-host network namespace. It also
has dropped capabilities, a new session, and parent-death semantics.
Its inherited environment is cleared before a small fixed environment is
constructed and the effective configured `sandbox` scope is added. Those values are
deliberately visible to the model and cannot replace fixed sandbox values such
as `HOME`, `PATH`, or `TMPDIR`.

The host and worker communicate over the worker's anonymous stdin/stdout pipes
using length-prefixed, versioned JSON frames. There is no socket, listening
port, or filesystem control endpoint. Requests carry an identifier, direct
argument vector, bounded input, optional duration, and output ceiling. Protocol 4
tracks independent requests without serial admission, four-active or 64-outstanding
limits. Transport backpressure bounds each encoded frame and gives cancellation
and shutdown priority at whole-frame boundaries while preserving request order.
A request-tagged start notification records launch; the worker owns the command
clock from actual spawn through completion. Transport/startup deadlines are separate
from optional command deadlines; quiet unlimited commands are not stalled transports.
Terminal acknowledgements and request IDs prevent delayed cancellation or result
frames from affecting another execution. A command already completed in the worker
cannot become a timeout merely because its result transmission is delayed.

The mount view is:

```text
/                              host root, read-only at identical paths
<captured launch CWD>          explicit same-path bind, read/write or read-only
/tmp                           private writable temporary filesystem by default
private runtime directory     private writable runtime filesystem
/proc                          sandbox process namespace
/dev                           minimal sandbox devices
```

Host `/proc`, `/sys`, `/dev`, `/run`, privileged sockets, desktop buses, agent
sockets, and container-engine sockets are not made available as host resources.
System executables and libraries needed by sandbox commands remain visible
through the read-only host-root view.

The exact-path mount contract means a launch from
`/home/alice/worktrees/example` also starts every sandbox operation in
`/home/alice/worktrees/example`. Absolute paths do not need translation.

## Bubblewrap filesystem authority

With `filesystem.cwd_writable = true` (the packaged default), the captured
launch CWD subtree is the maximum persistent host mutation authority for
Bubblewrap operations. With `false`, the CWD remains readable but cannot be
modified through the sandbox. In both cases the broader ordinary host tree is
readable and read-only except for the main configuration's `hidden_paths`.

Both modes create an explicit same-path CWD bind after the private mounts:
`--bind` for writable access, `--ro-bind` for read-only access. Private `/tmp`
and runtime directories persist across tool calls and logical Pi sessions in
the same process, then disappear when `pi-sandbox` exits. A CWD beneath `/tmp`
remains visible through its explicit bind while the rest of `/tmp` stays private.
When CWD is exactly `/tmp`, only writable access is supported; that explicit host
bind masks the private `/tmp` mount. Read-only CWD exactly `/tmp` is rejected.
CWD `/` and overlaps with `/proc`, `/sys`, `/dev`, or `/run` remain rejected.

Hidden directories are private tmpfs masks; hidden regular files use
`--ro-bind-data` with a distinct inherited read-only EOF descriptor for each
effective file mask. The host opens `/dev/null` once, duplicates that input into
the child's descriptor slots, and closes its descriptor immediately after
spawning. Bubblewrap consumes those inputs during startup and creates private
empty file masks without persistent host placeholders. Startup silently skips
missing targets and requires existing targets to be canonical directories or
regular files. Symlink components, including dangling links and ancestors of
missing targets, permission errors, non-directory ancestors, and special files
fail startup. Skipped paths created later on the host may remain visible until
restart unless another mask covers them. Mount planning
applies outer masks before restoring CWD and interior masks afterward. Nested
redundant entries are reduced separately in these groups; the final directory masks are
remounted read-only without recursively changing CWD permissions, while file
mask data is read-only from creation. This retains
ordinary host utility access while removing siblings beneath a hidden runs
parent. Exact CWD, `/`, `/tmp`, and private-system overlaps are rejected. The
policy is immutable for the process and is not supplied by user/group overrides.

Structured tools validate their inputs and report errors coherently, but the
mount namespace enforces filesystem permissions. An approved Bash command can
write private temporary state even when the CWD is read-only. Tool approval
cannot broaden filesystem access. Direct mode requires `cwd_writable = true`
and empty `hidden_paths`
and does not provide a filesystem ceiling. Managed host tools retain their
separate host authority.

## Network authority

For Bubblewrap tools, the required administrative mode is `none`, `local`, or `host`.
`none` creates a private network namespace and denies `socket`. `local` retains
that namespace and allows IPv4/IPv6 TCP/UDP sockets on loopback, the only active
interface. There are no external routes, host access or forwarding. `host` shares the
complete host network namespace and permits socket creation, including host
loopback, LAN, Internet, and reachable Unix-domain services. Bubblewrap does not
provide destination filtering, and Pi Sandbox exposes no filtered network mode.
Provider networking continues independently in the trusted host-side Pi
process. Managed host tools and direct built-in execution use the invoking
user's complete host network authority. Direct mode therefore requires the
explicit `host` value.

A classic seccomp BPF filter always denies the `io_uring` control syscalls,
`link`, and `linkat`; offline mode additionally denies `socket`. Anonymous
`socketpair()` in `none` and `local` permits only connected Unix stream pairs,
which Bun uses when spawning a child. Datagram pairs and named Unix sockets
remain blocked in these modes. The
executor streams the compiled filter to Bubblewrap on a dedicated inherited
file descriptor and rejects unsupported architectures before execution.

## Execution and lifecycle

Structured tools use fixed absolute executables with explicit argument arrays;
no host shell is implied. Arguments, input and output are bounded. Commands have
no implicit timer; caller timeouts and the optional administrator maximum begin
at successful launch, after approvals, file coordination and transport waiting.
The maximum applies separately to each command in a multi-step operation.

All backends preserve Pi's scheduling and same-file mutation coordination without
an extra serial queue or command-count ceiling. Commands complete independently;
background descendants may survive completion and logical session replacement.
Scheduling is not exclusion against surviving writers, including the accepted
host Git destination race in [security.md](security.md).

Match pinned Pi's 100 ms post-exit idle drain, restarting on every output chunk,
without another absolute drain deadline. The optional command timer remains
active through drain; unlimited commands can continue draining until quiet, closed,
cancelled or over the output bound. Completion detaches streams and callbacks.

Cancellation, timeout, overflow, callback failure and spawn failure settle only
the affected execution. Nonzero exit is an ordinary result. Best-effort process-group
cleanup applies only while the direct child remains active; never signal a reaped
child's old PID/PGID. Linux final executor shutdown retains its namespace boundary;
fatal worker/transport failure may end the executor. Mac survivors remain confined
to their original grants. No watcher, guardian, Python helper or descendant monitor
is added. Shared tracking, timeout resolution and output/completion handling are
backend-neutral where practical; launch and termination remain backend-specific.

There is never a direct-host fallback. Direct built-in execution occurs only
when `execution.backend = "direct"` was admitted at startup. Managed host
execution occurs only for a tool whose compiled definition selects it. Neither
is a recovery path for a Bubblewrap failure.

## Model-tool event collection

Auditing uses the same concurrent service and HTTP/1.1 protocol over Unix or
HTTPS as administrative bootstrap. Each request creates a direct, unpooled Undici
client with explicit socket/TLS options, independent of Pi's global dispatcher.
The pinned transport submodules bypass Bun's package shim; Undici owns HTTP
framing and a bounded response-prefix check enforces version 1.1. Compiled clients
require Bun 1.4.5 or newer, including the explicit CA trust and HTTP/3 fixes. Local-file builds may compile that endpoint
for optional auditing. The daemon attributes Unix requests to kernel UID/PID and
HTTPS requests to authenticated username assertions, and stamps schema-7 records
with explicit provenance and local/service policy origin.

Audited tools require accepted execution intent before effects. The service
acknowledges successful local syslog submission, not durable storage. The client
serializes events per handle while separate sessions proceed concurrently.
Completion failure never retries an effect. A later explicit user-input/export
checkpoint can check or reopen audit state, without refetching configuration or
replaying events. Registered commands, background LLM work and queued-message
draining do not become reconnect schedulers. See [the service contract](managed-service.md#shared-protocol-and-auditing).

Common `audit.tools` exhaustively identifies named subjects; MCP audit stays in
its server rules. Records retain child invocation, configured Bash command and
user-export metadata. Syslog facility belongs to the listener manifest, not the
client policy. The service does not execute operations or independently verify
client-reported effects. Host logging owns persistence, rotation and forwarding.

## Explicit private-file saving

Normal interactive exit offers the same save workflow before terminal and sandbox
teardown when exports are enabled and a bounded sandbox inventory finds regular
files, including hidden descendants, or cannot complete the check. Empty scratch
skips the prompt. The application-owned `beforeInteractiveQuit`
callback can cancel exit; signals abort that callback and continue cleanup.

The managed `/sandbox save` command lives alongside diagnostics in the forced
application extension. Its application-owned controller handles the terminal picker,
manifest review, host destination validation and publication. The reusable sandbox
runtime supplies a separate export-source capability through a trusted constructor
callback; it is absent from `SandboxExecutor` and model-tool contexts.

Main policy may enable saving with either writable or read-only CWD on a confined
backend. Publication remains a host-user operation, including when its reviewed
destination is inside writable CWD; private scratch destinations remain excluded.
Foreground idle and managed-child quiescence do not stop surviving background
commands. Destination, staging and replacement races with those commands are an
accepted limit of this host publisher, as with host Git cloning; it does not add
a confined writer or process monitor. User review, required audit and existing
publication checks remain in place. See [the export trust contract](security.md#user-directed-sandbox-file-export).

Bubblewrap worker protocol 6 carries paged inventory and bounded pull reads within
the existing namespace. Seatbelt starts a transient restricted reader role under
its existing profile, packaged for both the compiled application and stock Node/Bun
extension consumers. Direct execution exposes no private export source. Export
cancellation closes only its reader resources; it does not stop unrelated commands.
Logical session shutdown cancels the active picker/copy before executor and audit
teardown. Saving is manual, and neither session switching nor quitting preserves
private scratch automatically.
