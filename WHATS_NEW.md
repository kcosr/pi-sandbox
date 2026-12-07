# What's New

## 0.15.1 - 2026-12-07

### Workspace modes

- Run `pi-sandbox --list-workspace-modes` to see the workspace modes permitted for your account, their descriptions, and your default mode.
- Pass `--workspace-mode NAME` before Pi arguments to start in a specific allowed workspace mode.
- Run `/sandbox`, `/sandbox mounts`, or `/sandbox policy` inside a session to inspect your active workspace mode, filesystem boundaries, and tool permissions.

### Administrator-configured MCP servers

- For administrator-configured HTTP MCP servers that use OAuth, sign in with `pi-sandbox mcp login <server>` and sign out with `pi-sandbox mcp logout <server>` (supports both automatic browser sign-in and pasting the redirect URL over SSH).
- Use `/mcp` inside a session to sign in or out, toggle admitted servers, and change tool exposure (`direct`, `codemode`, or `hidden`). Use `/sandbox mcp` to view active MCP server status and policies.

### Saving sandbox files and user options

- Use `/sandbox save` in confined sessions (when enabled by policy) to review and copy files out of private sandbox scratch space; exiting interactively prompts if unsaved scratch files remain.
- Use `/extensions` (or `--enable-extension ID` / `--disable-extension ID`) to manage administrator-admitted optional extensions, and `--agent-dir DIR` (or `PI_CODING_AGENT_DIR`) to select your user state directory.
