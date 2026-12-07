import { AftPool, resolveBinary } from "./lib/aft.js";
import { registerAftTools } from "./lib/tools.js";

export const name = "dsh-aft";

/** Tool registry first; the working directory service locates each session's project root. */
export const inject = ["tools", "workingDirectory"];

const DEFAULT_IDLE_TIMEOUT_MS = 600_000;
const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Register the AFT tools.
 *
 * The AFT binary is resolved per call rather than at load time: a missing or
 * broken binary must surface as a readable tool error, not as a bundle that
 * refuses to load and takes the rest of the profile with it.
 */
export function apply(ctx, config = {}) {
  const settings = normalizeConfig(config);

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

  const resolveRoot = (exec) => {
    if (settings.projectRoot) return settings.projectRoot;
    const session = exec?.agent?.session;
    if (session) {
      try {
        const directory = ctx.workingDirectory.get(session);
        if (directory) return directory;
      } catch {
        // A session without a recorded directory falls back to the profile
        // default below; the tool error, if any, comes from AFT itself.
      }
    }
    return ctx.workingDirectory.defaultDirectory ?? process.cwd();
  };

  ctx.effect(() => {
    const disposeTools = registerAftTools(ctx, {
      scope: (tool) => ctx.tools.register(tool),
      poolFor: getPool,
      resolveRoot,
      timeoutMs: settings.timeoutMs,
    });
    return () => {
      disposeTools();
      cached?.pool.dispose();
      cached = undefined;
    };
  });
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
