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

- `npm test` — 39 tests: binary resolution, framing, reuse, refusal, timeout,
  cancellation, crash recovery, corrupt stream, tool mapping and validation,
  pool `describe()`, the call ledger, the status route and the client module.
- End-to-end against AFT 0.70.0 on this repository: `outline`, `zoom`,
  `search` (lexical), `call_tree` all return content.
- Not yet verified in a live DSH session on a second session/restart.

## Status endpoint and panel

The dashboard is a read-only view over one host route. `lib/rpc.js` registers it
on the context's `webServer` as `{ kind: "prefix", path: "/api/dsh-aft" }`;
`client.js` is the panel. Without a `webServer` the plugin loads normally and
only logs a warning.

Request: `POST /api/dsh-aft` with a JSON body
`{ "method": "status" | "selftest" }`. The route answers loopback callers only:
`Host` must be loopback (or the server's own host) and, when `Origin` is
present, it must match `Host`. Everything else is `403`; a non-POST verb is
`405`; an unknown path or method is `404`. Responses are
`{ ok: true, value }` or `{ ok: false, error: { code, message } }`.

`status` returns:

```json
{
  "ok": true,
  "value": {
    "plugin": {
      "name": "dsh-aft",
      "version": "0.2.0",
      "registeredAt": "2026-12-07T07:10:03.512Z",
      "toolCount": 5,
      "tools": [
        {
          "name": "aft_outline",
          "description": "Return a structural outline of a file, directory, or URL: symbols with line ranges, or the tree of indexed files and projects when given a directory. AFT must index the project first, so a large repository may take a while on the first call.",
          "calls": 3,
          "failures": 0,
          "lastAt": 1765090203551,
          "lastOk": true,
          "lastCode": null
        }
      ]
    },
    "binary": {
      "path": "/Users/tao/.cache/aft/bin/v0.70.0/aft",
      "version": "v0.70.0",
      "found": true
    },
    "pool": {
      "total": 1,
      "roots": [
        {
          "root": "/Users/tao/code/dsh-aft",
          "pid": 72511,
          "startedAt": 1765090199000,
          "lastCallAt": 1765090203551,
          "calls": 3,
          "failures": 0,
          "lastError": null,
          "pending": 0
        }
      ]
    },
    "stats": {
      "total": 3,
      "failures": 0,
      "recent": [
        {
          "at": 1765090203551,
          "tool": "aft_outline",
          "root": "/Users/tao/code/dsh-aft",
          "command": "outline",
          "ok": true,
          "ms": 42,
          "code": null,
          "message": null
        }
      ]
    }
  }
}
```

`selftest` runs one `status` command through the pool for
`workingDirectory.defaultDirectory` (falling back to the process cwd) and
returns `{ ok, ms, text, code, message }`. A transport failure or a missing
binary is `ok: false` with `code: "transport"`, not an HTTP error.

Counters live in `lib/stats.js`: a 40-entry ring buffer with one entry per tool
attempt, including argument-validation failures. `AftPool.describe()` supplies
the pool rows and never starts a process; `resolveBinaryInfo()` mirrors
`resolveBinary()`'s lookup order and reports `found: false` instead of throwing.

## Known gaps

- Semantic index is not built by the pool; AFT reports `lexical` matches until
  its own semantic index exists.
- `aft_inspect` reports PARTIAL without a language server or installed deps.
- No metrics/log events of our own; AFT's stderr tail is included in transport
  errors only.
