/**
 * DSH tool definitions backed by AFT's read-only knowledge surface.
 *
 * AFT's own adapters hoist the host's read/write/bash tools. We deliberately do
 * not: with two writers on the same file, position-based edits and backups can
 * lose concurrent changes. Only AFT's navigation and analysis commands are
 * exposed, so nothing here mutates a file.
 */

const callgraphOps = [
  "call_tree",
  "callers",
  "impact",
  "trace_to",
  "trace_to_symbol",
  "trace_data",
];

/** Wire command + argument shape for the tools that are one AFT command. */
const specs = [
  {
    name: "aft_outline",
    command: "outline",
    label: "AFT outline",
    description:
      "Return a structural outline of a file, directory, or URL: symbols with line ranges, " +
      "or the tree of indexed files and projects when given a directory. " +
      "AFT must index the project first, so a large repository may take a while on the first call.",
    parameters: {
      type: "object",
      properties: {
        target: {
          description: "File path, directory, project name, URL (http/https), or pr://OWNER/REPO/N/diff.",
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
        },
        files: {
          description: "With a directory target: only these files, relative to the target.",
          type: "array",
          items: { type: "string" },
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
    toCall: (args) => ({ command: "outline", arguments: prune(args) }),
  },
  {
    name: "aft_zoom",
    command: "zoom",
    label: "AFT zoom",
    description:
      "Read exact symbol bodies without reading the whole file: same-file or cross-file, " +
      "optionally annotated with call-graph edges. Cheaper than a full read when you only " +
      "need one function.",
    parameters: {
      type: "object",
      properties: {
        path: { description: "File containing the symbols.", type: "string" },
        symbols: {
          description: "Symbol names, or headings such as `Foo::method`.",
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
        },
        callgraph: { description: "Annotate the symbols with caller/callee edges.", type: "boolean" },
      },
      required: ["path", "symbols"],
      additionalProperties: false,
    },
    toCall: (args) => ({ command: "zoom", arguments: prune(args) }),
  },
  {
    name: "aft_inspect",
    command: "inspect",
    label: "AFT inspect",
    description:
      "Codebase-health snapshot: TODO/FIXME inventory, complexity and size outliers, dead code, " +
      "unused exports, and duplicate code. Sections that depend on a language server or on " +
      "installed dependencies report PARTIAL rather than zero findings.",
    parameters: {
      type: "object",
      properties: {
        sections: {
          description: 'Which sections: "todos", "metrics", "dead_code", "unused_exports", "duplicates", "diagnostics".',
          type: "array",
          items: { type: "string" },
        },
        scope: { description: "File or directory to inspect. Defaults to the whole project.", type: "string" },
        topK: { description: "How many findings per section.", type: "number" },
      },
      additionalProperties: false,
    },
    toCall: (args) => ({ command: "inspect", arguments: prune(args) }),
  },
  {
    name: "aft_search",
    command: "search",
    label: "AFT search",
    description:
      "Search code by meaning: hybrid semantic + lexical matching across the indexed project. " +
      "Understands intent, so a natural-language description finds related code that a regex " +
      "misses. Semantic mode needs its index; while it is off, matches are lexical and " +
      "labelled as such.",
    parameters: {
      type: "object",
      properties: {
        query: { description: "Natural-language description of what to find.", type: "string" },
        topK: { description: "How many matches.", type: "number" },
        path: { description: "Restrict the search to this file or directory.", type: "string" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    toCall: (args) => ({ command: "search", arguments: prune(args) }),
  },
  {
    name: "aft_callgraph",
    label: "AFT call graph",
    description:
      "Traverse the call or data-flow graph from one symbol: `call_tree` lists callees, " +
      "`callers` lists call sites, `impact` scope, `trace_to` follows a path to a target " +
      "symbol, `trace_data` follows a data flow. Requires the call-graph index; a repository " +
      "that has not been built reports that it is building or unavailable instead of guessing.",
    parameters: {
      type: "object",
      properties: {
        op: { description: "Operation to run.", type: "string", enum: callgraphOps },
        file: { description: "File containing the starting symbol.", type: "string" },
        symbol: { description: "Starting symbol.", type: "string" },
        depth: { description: "How many edges to follow.", type: "number" },
        toSymbol: { description: "Target symbol, for trace_to / trace_to_symbol.", type: "string" },
        toFile: { description: "File defining the target symbol, for trace_to_symbol.", type: "string" },
        expression: { description: "Data-flow expression to follow, for trace_data.", type: "string" },
      },
      required: ["op", "file", "symbol"],
      additionalProperties: false,
    },
    toCall: (args) => {
      const { op, ...rest } = args;
      if (!callgraphOps.includes(op)) {
        throw new Error(`aft_callgraph: op must be one of ${callgraphOps.join(", ")}.`);
      }
      if ((op === "trace_to" || op === "trace_to_symbol") && !rest.toSymbol) {
        throw new Error(`aft_callgraph: ${op} requires toSymbol.`);
      }
      if (op === "trace_data" && !rest.expression) {
        throw new Error("aft_callgraph: trace_data requires expression.");
      }
      return { command: op, arguments: prune(rest) };
    },
  },
];

/** Plain text result; AFT answers with prose, not structured records. */
const textDocSchema = {
  type: "object",
  properties: {
    text: { type: "string", description: "AFT's answer." },
  },
  required: ["text"],
  additionalProperties: false,
};

/**
 * Name and one-line description of every registered tool, for status
 * surfaces. Kept separate from the JSON Schemas: the dashboard needs labels,
 * not parameter contracts.
 */
export const AFT_TOOLS = specs.map(({ name, description }) => ({ name, description }));

/**
 * Register every AFT tool on the context in the given scope.
 *
 * `resolveRoot(exec)` supplies the project root for the call; `poolFor()`
 * returns the shared AftPool; `onCall(record)` receives one ledger entry per
 * attempt. All three are injected so this file stays testable.
 */
export function registerAftTools(ctx, { scope, poolFor, resolveRoot, timeoutMs, onCall }) {
  const disposers = specs.map((spec) =>
    scope({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      output: {
        schema: textDocSchema,
        render: (_args, value) => [{ type: "text", text: value.text }],
      },
      timeoutMs,
      isConcurrencySafe: true,
      async execute(args, exec) {
        const startedAt = Date.now();
        let root = null;
        let command = spec.command ?? null;
        let response;
        let failure;
        try {
          root = await resolveRoot(exec);
          const call = spec.toCall(args);
          command = call.command;
          response = await poolFor().call({
            root,
            name: command,
            arguments: call.arguments,
            sessionId: exec.sessionId,
            signal: exec.signal,
            timeoutMs,
          });
        } catch (error) {
          failure = error;
        }

        const ok = !failure && response?.success === true;
        // Exactly one ledger entry per attempt, whatever the failure mode:
        // transport error, refused call, or an invalid argument.
        onCall?.({
          at: startedAt,
          tool: spec.name,
          root,
          command,
          ok,
          ms: Date.now() - startedAt,
          code: failure ? (failure.code ?? "error") : ok ? null : (response.code ?? "error"),
          message: failure
            ? failure.message
            : ok
              ? null
              : (response.message ?? "AFT refused the call"),
        });

        if (failure) throw failure;
        if (!ok) {
          throw new Error(
            `${spec.name}: ${response.code ?? "error"}: ${response.message ?? "AFT refused the call"}`,
          );
        }
        return { text: String(response.text ?? "") };
      },
    }),
  );
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/** Drop undefined/null so AFT sees only what the caller set. */
function prune(args) {
  const out = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}
