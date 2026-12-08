import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AftPool, resolveBinary, resolveBinaryInfo } from "./lib/aft.js";
import { registerRpc } from "./lib/rpc.js";
import { AFT_TOOLS, registerAftTools } from "./lib/tools.js";
import * as stats from "./lib/stats.js";

export const name = "dsh-aft";

/**
 * Only the tool registry is required. The working-directory service is used
 * opportunistically: a profile that does not load it must still get the tools,
 * with the profile default (or process cwd) as the project root.
 */
export const inject = ["tools"];

const DEFAULT_IDLE_TIMEOUT_MS = 600_000;
const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Register the AFT tools.
 *
 * The AFT binary is resolved per call rather than at load time: a missing or
 * broken binary must surface as a readable tool error, not as a bundle that
 * refuses to load and takes the rest of the profile with it.
 */
function optionalService(ctx, name) {
  // A service that is not injected throws on property access, so try it first,
  // then the cordis lookup that works without an inject entry.
  try {
    const service = ctx[name];
    if (service) return service;
  } catch {
    /* not injected */
  }
  try {
    return typeof ctx.get === "function" ? ctx.get(name) : undefined;
  } catch {
    return undefined;
  }
}

export function apply(ctx, config = {}) {
  const settings = normalizeConfig(config);

  // Temporary diagnostic: dump the client module graph so a missing sidebar
  // entry can be told apart from a module that never reaches the page.
  dumpClientGraph(ctx);

  let cached;
  const getPool = () => {
    const binaryPath = settings.binary || resolveBinary();
    if (!cached || cached.binaryPath !== binaryPath) {
      cached?.pool.dispose();
      cached = {
        binaryPath,
        pool: new AftPool({
          binaryPath,
          idleTimeoutMs: settings.idleTimeoutMs,
          timeoutMs: settings.timeoutMs,
        }),
      };
    }
    return cached.pool;
  };

  const resolveRoot = async (exec) => {
    if (settings.projectRoot) return settings.projectRoot;
    // Reading an uninjected Cordis service throws; the service is optional.
    const directory = optionalService(ctx, "workingDirectory");
    if (directory && exec?.agent) {
      try {
        // ensure() is authoritative: it returns the session's recorded
        // directory and falls back to the deployment default.
        if (typeof directory.ensure === "function") {
          const path = await directory.ensure(exec.agent, exec.signal);
          if (path) return path;
        }
        const path = directory.get?.(exec.agent.session);
        if (path) return path;
      } catch {
        // A session without a usable directory falls through to the default.
      }
    }
    return directory?.defaultDirectory ?? process.cwd();
  };

  // The panel's self-test runs against the deployment default, not a session
  // directory: it must answer even when no session or tool call exists yet.
  const defaultRoot = () => {
    const directory = optionalService(ctx, "workingDirectory");
    return directory?.defaultDirectory ?? process.cwd();
  };

  ctx.effect(() => {
    const disposeTools = registerAftTools(ctx, {
      scope: (tool) => ctx.tools.register(tool),
      poolFor: getPool,
      resolveRoot,
      timeoutMs: settings.timeoutMs,
      onCall: stats.recordCall,
    });
    stats.registerTools(AFT_TOOLS.map((tool) => tool.name));

    // Status describes; it must never spawn a process or throw because the
    // binary is missing. Only a real tool call pays the spawn cost.
    const describe = () => ({
      binary: resolveBinaryInfo({ binary: settings.binary }),
      pool: cached ? cached.pool.describe() : { total: 0, roots: [] },
    });
    const selftest = () => runSelftest(getPool, defaultRoot);

    const disposeRpc = registerRpc(ctx, {
      describe,
      tools: AFT_TOOLS,
      statsApi: stats,
      selftest,
    });

    // Outside the page, the receipt is how a reload proves itself.
    stats.writeReceipt({
      tools: AFT_TOOLS.map((tool) => tool.name),
      webServer: typeof disposeRpc === "function",
    });

    return () => {
      disposeRpc?.();
      disposeTools();
      cached?.pool.dispose();
      cached = undefined;
    };
  });
}

/**
 * Run one AFT `status` call for the panel. Never rejects: a missing binary or
 * a dead process is a normal "self-test failed" result for a status surface.
 */
async function runSelftest(getPool, defaultRoot) {
  const startedAt = Date.now();
  try {
    const response = await getPool().call({ root: defaultRoot(), name: "status", arguments: {} });
    const ok = response.success === true;
    return {
      ok,
      ms: Date.now() - startedAt,
      text: String(response.text ?? ""),
      code: ok ? null : (response.code ?? "error"),
      message: ok ? null : (response.message ?? "AFT refused the service check"),
    };
  } catch (error) {
    return {
      ok: false,
      ms: Date.now() - startedAt,
      text: "",
      code: "transport",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function normalizeConfig(config) {
  const positive = (value, fallback) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
  const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : "");
  return {
    binary: text(config.binary),
    projectRoot: text(config.projectRoot),
    idleTimeoutMs: positive(config.idleTimeoutMs, DEFAULT_IDLE_TIMEOUT_MS),
    timeoutMs: positive(config.timeoutMs, DEFAULT_TIMEOUT_MS),
  };
}

/**
 * Temporary diagnostic: write what the host's client module registry composed,
 * so a symptom "the entry is missing from the sidebar" can be attributed to
 * either composition (nothing served) or activation (served but not applied).
 */
function dumpClientGraph(ctx) {
  const home = process.env.DSH_HOME ?? join(process.env.HOME ?? ".", ".dsh");
  const file = join(home, "aft", "client-graph.json");
  let registry;
  try {
    registry = optionalService(ctx, "clientModules");
  } catch {
    registry = undefined;
  }
  let result;
  try {
    if (registry === undefined) {
      result = { registry: false };
    } else if (typeof registry.graph !== "function") {
      result = { registry: true, graph: false, keys: Object.keys(registry).slice(0, 20) };
    } else {
      const graph = registry.graph();
      const entries = Array.isArray(graph?.entries) ? graph.entries : [];
      result = {
        registry: true,
        graph: true,
        rev: graph?.rev ?? null,
        count: entries.length,
        mine: entries.filter((entry) => String(entry?.id ?? "").includes("aft")),
        ids: entries.map((entry) => entry?.id ?? null),
      };
    }
  } catch (error) {
    result = { registry: registry !== undefined, error: String(error?.message ?? error) };
  }
  try {
    writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  } catch {
    // Diagnostics must never break the bundle that carries them.
  }
}
