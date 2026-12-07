# dsh-aft

[AFT](https://github.com/cortexkit/aft) (agent-file-tools) code intelligence for
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

AFT ships adapters for OpenCode, Pi and OMP. This bundle is the missing DSH
adapter: it speaks AFT's documented standalone protocol (line-delimited JSON on
stdin/stdout) and registers five **read-only** tools.

## Why read-only

AFT's own adapters also hoist the host's `read`, `write`, `edit` and `bash`.
This bundle deliberately does not. Running AFT's writers next to the host's
writers puts two independent edit implementations on the same file, and
position-based edits plus backups can silently lose a concurrent change. The
navigation commands have no such hazard, so only they are exposed.

## Tools

| Tool | Answers | Key params |
|------|---------|------------|
| `aft_outline` | What is in this file / directory? Symbols with line ranges, or the indexed tree | `target`, `files` |
| `aft_zoom` | Show me just this function | `path`, `symbols`, `callgraph` |
| `aft_search` | Where is the code that does X? Hybrid semantic + lexical | `query`, `topK`, `path` |
| `aft_inspect` | Where is the debt? TODOs, complexity outliers, dead code, unused exports, duplicates | `sections`, `scope`, `topK` |
| `aft_callgraph` | Who calls this, what does it call, what breaks if it changes | `op`, `file`, `symbol`, `depth`, `toSymbol`, `toFile`, `expression` |

`aft_callgraph` ops: `call_tree`, `callers`, `impact`, `trace_to`,
`trace_to_symbol`, `trace_data`.

## Requirements

- DSH 0.1.x with bundle plugin support.
- The `aft` binary. Install it once with `npx @cortexkit/aft doctor --fix`, or
  point at an existing build with `AFT_BINARY` or the `binary` config option.

Resolution order: `binary` config → `AFT_BINARY` → the AFT download cache
(`~/.cache/aft/bin/<version>/aft`) → `PATH`. A missing binary surfaces as a
readable tool error on the first call, never as a plugin that refuses to load.

## Install

```sh
git clone https://github.com/tao1020/dsh-aft ~/code/dsh-aft
```

Then add that absolute directory as a plugin through DSH's plugin manager, or:

```sh
dsh plugin --profile desktop install ~/code/dsh-aft
```

Restart DSH, then check `aft_outline` in a session.

## Config

Set in the bundle entry (`cordis.patch.yml`), all optional:

| Key | Default | Meaning |
|-----|---------|---------|
| `binary` | `''` | Pin the AFT executable. Empty = auto-detect. |
| `projectRoot` | `''` | Force one project root. Empty = the session working directory, then the profile default. |
| `idleTimeoutMs` | `600000` | Kill an idle AFT process; it restarts on demand. |
| `timeoutMs` | `120000` | Per-call ceiling, including index construction on a cold large repo. |

## How it works

- One AFT process per project root, spawned lazily with that root as its cwd.
- Every process is `configure`d before its first tool call
  (`harness: "mcp:dsh"`, `project_root`, indexes trigram + callgraph). AFT
  refuses index-backed commands until it knows the root.
- A process that dies, hangs or writes a non-protocol line is dropped and
  replaced on the next call; the failure is reported to the caller.
- Calls are cancellable through the tool run context, and a call in flight never
  idles out.

## Limitations

- Semantic search is off until AFT's semantic index exists; matches are labelled
  `lexical` meanwhile. Enable `indexes.semantic` in AFT's own config to change
  that.
- `aft_callgraph` reports `callgraph_off` / `callgraph_building` while the call
  graph is unavailable; the first call on a large repository may spend its
  timeout building the index.
- `aft_inspect` relies on a language server for diagnostics and reports `PARTIAL`
  when one is not running.
- Indexes live in AFT's state (`~/.local/share/cortexkit/aft`), not in DSH.

## Development

```sh
npm test          # node --test --test-isolation=none
npm run check     # syntax checks
```

`--test-isolation=none` is deliberate: the suite spawns real child processes,
and the default per-file runner isolation keeps the runner alive waiting for
them in some Node 24 / macOS combinations. Run directly for the same result.

## Credits

AFT is MIT-licensed by CortexKit. This repository contains no AFT code; it only
speaks AFT's standalone protocol. See `NOTICE`.
