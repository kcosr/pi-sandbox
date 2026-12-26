# Models and authentication

## Administrative model catalog

The build-selected configuration source supplies the complete catalog. A service
build obtains the parsed catalog in its authenticated bootstrap response. A local
build reads the required absolute `models_file` in its selected TOML policy, as
the invoking user. Both paths validate the same strict Pi catalog object and
pass one immutable in-memory snapshot to Pi. Refresh, session replacement and
managed children reuse that snapshot; they do not reread a file or fetch policy.
A new application process obtains new administrative inputs.

Pi's internal model catalog, user `models.json`, persistent model caches and
OpenRouter's downloaded catalog cannot add providers or models. Neither
`PI_CODING_AGENT_DIR` nor Pi settings redirect the administrative source. Only a
local distribution compiled with `allow_config_override = true` accepts a leading
`--config FILE`; that capability delegates policy choice to its caller.

The public local distribution includes one unauthenticated localhost model as a
schema example. Administrators replace it with their deployment's catalog.
User-owned additions or merges into an administrator catalog are not supported.

## Supported model connections

Managed catalogs support local and remote OpenAI-compatible chat endpoints through
`openai-completions` or `openai-responses`. Each model must have an explicit API
and base URL, supplied on the model or inherited from its configured provider.
Provider IDs are administrator-chosen labels: naming a provider `openai` does not
load native OpenAI models, credentials or login behavior. Providers without
explicit models do not inherit any built-in models.

Native provider integrations, including Bedrock, Vertex, Anthropic, Codex and
Copilot authentication, are unsupported. Model OAuth, personal API-key login,
cloud credential chains, image generation and classifier APIs are not admitted.
A model served through an allowed compatible endpoint uses that configured
protocol regardless of the model's underlying vendor.

When upgrading to policy schema 18, remove `[model_auth]` and any model `oauth`
configuration. Replace native integrations with explicitly configured compatible
endpoints where available. Existing compatible catalogs retain their credentials
in the administrative source; no personal `auth.json` migration is performed.

## Provider example

```toml
[environment.pi]
MODEL_TOKEN = { file = "/etc/pi-sandbox/secrets/model-token" }
MODEL_USER = "{{username}}"
```

```json
{
  "providers": {
    "managed-openai-compatible": {
      "baseUrl": "https://models.example.net/v1",
      "api": "openai-completions",
      "apiKey": "$MODEL_TOKEN",
      "headers": { "X-Agent-Access-User": "$MODEL_USER" },
      "models": [
        {
          "id": "example-model",
          "name": "Example Model",
          "reasoning": false,
          "input": ["text"],
          "contextWindow": 32768,
          "maxTokens": 8192,
          "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }
        }
      ]
    }
  }
}
```

Provider and model fields follow the pinned Pi release's `models.json` schema.
The optional `$schema` editor hint is accepted without fetching a schema. Unsupported
APIs, malformed catalogs and forbidden authentication expressions fail startup.
For OpenAI-compatible completions, the client sends the resolved key as a bearer
value; explicitly configured provider/model headers are retained.

When configured providers share a model ID, use `--model provider/model` to
resolve ambiguity. Pi also retains explicit custom model-ID behavior within a
configured provider. The configured catalog controls discovery, not the provider
service's model-ID authorization; that service must enforce its own access limits.

## Administrative credentials

Both configuration profiles use the same authentication rules. Model config
values may be literal strings or `$VARIABLE` references to the captured,
expanded `environment.pi` map. Ambient shell variables never repair a missing
key or header, and later `process.env` changes do not alter the snapshot.
Command expressions beginning with `!` are rejected in provider keys, provider
headers, model headers and all override headers, including unused entries in
`modelOverrides`, `imageModelOverrides` and `classifierModelOverrides`. The latter
two cannot enable image generation or classification. Compatible chat models
can still accept images as input.
Resolved bytes are opaque and are never interpolated or executed again.

Header-only authentication requires a configured `Authorization` header. Other
headers, such as `x-api-key` and `api-key`, may accompany an explicit `apiKey`;
alone they do not make a provider available.

A missing administrative key makes that credential source unavailable. A missing
provider header makes that provider unavailable; a missing model header hides
only that model. Another usable configured provider or sibling model remains
available. Diagnostics identify the provider/model and missing variable name,
without exposing values.

Authentication uses only the administrative snapshot. The launcher rejects
request-level `--api-key` overrides; SDK/runtime key and authentication-environment
overrides are also rejected. The compatible client ignores ambient model keys
and SDK account/header defaults. For a local endpoint that requires no
authentication, configure a dummy API key as in the public catalog. Pi-scoped
values stay out of sandbox commands and managed extension commands except through
their explicit credential projection rules.

The service-access Basic credential is separate from model-provider credentials.
It is compiled into service builds (or a local build's optional audit endpoint)
and cannot come from returned policy. See [managed service](managed-service.md).

Pi's ordinary model-transport proxy settings remain available. They relay requests
to the configured provider origin; they do not select a catalog or supply a
missing managed credential. Configuration and audit service connections use their
own fixed endpoint and trust settings and ignore these proxy settings.

## Credential commands and user state

Managed model authentication never reads or writes Pi's personal `auth.json`.
`/login`, `/logout`, `auth login` and `auth logout` cannot add or remove model
credentials. Existing personal files remain untouched, and `model_auth` is a
rejected policy field rather than an opt-in switch.

Read-only `auth check` and credential-printing commands resolve the configured
administrative source. `auth print-api-key --model ...` can identify configured
providers without a personal store entry. Explicit printing reveals the selected
credential to its caller by design. `PI_CODING_AGENT_DIR` and `--agent-dir` still
select ordinary user state such as sessions, settings, skills and themes; they
cannot change model authentication or administrative configuration.

These restrictions apply to the managed application. Ordinary Pi with the
standalone extensions keeps its own model-authentication behavior. MCP connection
authentication and the service-access Basic credential are separate; this change
does not enable MCP OAuth or change either connection's existing authentication.

## Prompt cache warming

Managed root sessions default to Pi's `streaming` cache-warming mode. A user's
explicit global `cacheWarming` setting may select `idle` or `off`; project settings
cannot change it. Idle warming can make provider requests between turns and incur
usage. Managed child sessions keep warming disabled. The upgrade does not adopt
upstream's idle default for existing managed users.

## Account and machine values

Use `{{username}}`/`{{uid}}` in authored Pi environment strings for the invoking
OS account. On macOS, optional `{{machine_id}}` expands the host hardware UUID.
The catalog itself is not macro-expanded. File-derived values remain literal.
A required unavailable machine ID fails resolution; unused macros do no lookup.
These identifiers are copyable values, not credentials or device attestation.
An endpoint must separately authenticate and authorize any asserted identity.

## Troubleshooting

Use `/sandbox` to identify the configuration source and selected workspace mode.
For a local source, inspect its reported TOML and catalog paths; for a service
source, inspect the listener's administrative files on the service host. A new
process is required after administrative edits. Confirm required key and header
names are in `environment.pi`, rather than exporting a shell variable. Configure
keys administratively; personal model login is unavailable.
Malformed catalogs fail startup; unavailable credentials leave only the affected
providers/models unavailable. No error triggers a local or built-in fallback.

## Session export

External session sharing is disabled. `/share` is not advertised and returns a
disabled message. Native `/export` remains available for HTML or JSONL output;
the separate user-only `/sandbox save` feature follows its own policy and audit
contract.
