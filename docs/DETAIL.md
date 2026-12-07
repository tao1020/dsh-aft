# Design notes

## Scope

AFT describes a full tool surface: hoisted `read`/`write`/`edit`/`apply_patch`/
`bash`/`grep`/`glob`, the `aft_*` tools, AST-grep, LSP diagnostics, background
shell sessions. This bundle ships only the read-only analysis half.

Reason: DSH already provides solid writers. Two independent writers on one file
is a correctness hazard, not a feature — AFT's edit path uses the host's line
numbers and textual anchors, so a host write between resolve and apply can
target the wrong range, and AFT's "nothing was modified" verifier only proves
AFT's own view is unchanged. Index-heavy navigation has no such conflict.

Deferred on purpose (not v1):

- hoisted filesystem writers and `bash`
- `ast_grep_search` / `ast_grep_replace`
- `lsp_diagnostics`
- `aft_import`, `aft_conflicts`, `aft_safety`, `aft_delete`, `aft_move` (writes)

## Protocol, as actually observed

AFT's standalone transport is line-delimited JSON over stdin/stdout

```
{ "id": "…", "command": "tool_call", "name": "outline", "arguments": { "target": "x.js" } }
```

- `name` must be the bare command (`outline`, `zoom`, `inspect`, `search`,
  `call_tree`, …). The adapter-facing names (`aft_outline`) are rejected with
  `unknown_command`.
- Parameters must be `configure`d first, otherwise cached-path commands fail
  with `root_resolution_failed`:

```
{ "id": "…", "command": "configure", "harness": "mcp:dsh",
  "project_root": "/abs/root",
  "config": [{ "tier": "user", "source": "<dsh-aft>",
               "doc": "{\"indexes\":{\"trigram\":true,\"callgraph\":true}}" }] }
```

- Responses carry `success`, optional `text`, `complete`, and on failure
  `code` + `message`. `complete: false` means the text was truncated, not that
  the call failed.
- Call-graph commands take `file` (not `path`). `trace_to_symbol` wants
  `toSymbol`/`toFile`, `trace_data` wants `expression`.

## Process model

One process per project root. AFT resolves relative paths against its own cwd,
so a shared process would need absolute-path rewriting in both directions; and
per-root processes keep parse trees warm without cross-project cache pressure.

The root comes from `ctx.workingDirectory.ensure(exec.agent, signal)` — the same
value the built-in shell tools use — falling back to `get(session)`, then the
profile default directory. `projectRoot` in the plugin config overrides all of
them.

`idleTimeoutMs`, per-call timeout, abort signal, and crash recovery are all in
`lib/aft.js`; the tool layer never owns a process.

## Verification

- `npm test` — 16 tests: binary resolution, framing, reuse, refusal, timeout,
  cancellation, crash recovery, corrupt stream, tool mapping and validation.
- End-to-end against AFT 0.70.0 on this repository: `outline`, `zoom`,
  `search` (lexical), `call_tree` all return content.
- Not yet verified in a live DSH session on a second session/restart.

## Known gaps

- Semantic index is not built by the pool; AFT reports `lexical` matches until
  its own semantic index exists.
- `aft_inspect` reports PARTIAL without a language server or installed deps.
- No metrics/log events of our own; AFT's stderr tail is included in transport
  errors only.
