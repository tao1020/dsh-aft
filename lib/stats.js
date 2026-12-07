/**
 * Call ledger for the AFT tools.
 *
 * The dashboard reads this through `lib/rpc.js`; nothing else consumes it. It
 * is deliberately a module-level singleton: one plugin instance owns one
 * ledger, and the counters must survive between RPC polls without the RPC
 * layer holding on to the pool or the tool registry.
 *
 * Everything returned by `snapshot()` is plain JSON: numbers, strings, nulls.
 * No functions, timers, processes or Errors are allowed to leak into it.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Newest-first call history is bounded; the panel shows at most 20. */
const MAX_RECENT = 40;

/** Per-tool counters, keyed by the registered tool name. */
const counters = new Map();

const state = {
  registeredAt: null,
  tools: [],
  total: 0,
  failures: 0,
  recent: [],
};

/** Drop every counter and history entry; a fresh registration starts clean. */
function clear() {
  counters.clear();
  state.registeredAt = null;
  state.tools = [];
  state.total = 0;
  state.failures = 0;
  state.recent = [];
}

function counterFor(tool) {
  let entry = counters.get(tool);
  if (!entry) {
    entry = { calls: 0, failures: 0, lastAt: null, lastOk: null, lastCode: null };
    counters.set(tool, entry);
  }
  return entry;
}

/**
 * Record the tools this plugin instance registered.
 *
 * Called once per `apply()`. Re-registration (a plugin reload) starts a fresh
 * ledger so counters never mix two registrations.
 *
 * @param {string[]} names Registered tool names, in registration order.
 * @returns {void}
 */
export function registerTools(names) {
  clear();
  state.tools = (Array.isArray(names) ? names : [])
    .filter((name) => typeof name === "string" && name !== "")
    .map((name) => String(name));
  state.registeredAt = new Date().toISOString();
  for (const name of state.tools) counterFor(name);
}

/**
 * Record one tool attempt, successful or not.
 *
 * @param {object} entry
 * @param {number} [entry.at] Epoch milliseconds when the attempt started.
 * @param {string} entry.tool Tool name.
 * @param {string|null} [entry.root] Project root the call ran against.
 * @param {string|null} [entry.command] AFT wire command.
 * @param {boolean} entry.ok Whether the tool returned a result.
 * @param {number} [entry.ms] Wall-clock duration.
 * @param {string|null} [entry.code] AFT error code, if the attempt failed.
 * @param {string|null} [entry.message] Error message, if the attempt failed.
 * @returns {object} The stored record.
 */
export function recordCall(entry = {}) {
  const at = Number.isFinite(entry.at) ? entry.at : Date.now();
  const ok = entry.ok === true;
  const record = {
    at,
    tool: typeof entry.tool === "string" && entry.tool !== "" ? entry.tool : "unknown",
    root: typeof entry.root === "string" ? entry.root : null,
    command: typeof entry.command === "string" ? entry.command : null,
    ok,
    ms: Number.isFinite(entry.ms) ? entry.ms : null,
    code: typeof entry.code === "string" && entry.code !== "" ? entry.code : null,
    message: typeof entry.message === "string" && entry.message !== "" ? entry.message.slice(0, 500) : null,
  };

  state.total += 1;
  if (!ok) state.failures += 1;

  const counter = counterFor(record.tool);
  counter.calls += 1;
  if (!ok) counter.failures += 1;
  counter.lastAt = at;
  counter.lastOk = ok;
  counter.lastCode = record.code;

  state.recent.unshift(record);
  if (state.recent.length > MAX_RECENT) state.recent.length = MAX_RECENT;
  return record;
}

/**
 * Snapshot the ledger as plain JSON.
 *
 * `tools` keeps the registration order and reports the counters for each
 * tool, including tools that were never called (zeros and nulls).
 *
 * @returns {{registeredAt: string|null, total: number, failures: number,
 *   tools: Array<{name: string, calls: number, failures: number,
 *     lastAt: number|null, lastOk: boolean|null, lastCode: string|null}>,
 *   recent: Array<object>}}
 */
export function snapshot() {
  return {
    registeredAt: state.registeredAt,
    total: state.total,
    failures: state.failures,
    tools: state.tools.map((name) => {
      const counter = counters.get(name) ?? {
        calls: 0,
        failures: 0,
        lastAt: null,
        lastOk: null,
        lastCode: null,
      };
      return {
        name,
        calls: counter.calls,
        failures: counter.failures,
        lastAt: counter.lastAt,
        lastOk: counter.lastOk,
        lastCode: counter.lastCode,
      };
    }),
    recent: state.recent.map((record) => ({ ...record })),
  };
}

export { MAX_RECENT };

/**
 * Write a registration receipt next to the user's DSH data.
 *
 * The desktop app authenticates its own web shell, so neither curl nor an
 * outside browser can ask the dashboard whether the plugin came up. This file
 * is the answer that survives outside the page: reload the plugin, and if the
 * timestamp moves, `apply()` ran and the tools were registered. Failures here
 * are swallowed on purpose — a receipt must never break a working plugin.
 */
export function writeReceipt({ tools, webServer, dir } = {}) {
  const target = dir ?? join(process.env.DSH_HOME || join(homedir(), ".dsh"), "aft");
  const path = join(target, "receipt.json");
  const payload = {
    at: new Date().toISOString(),
    pid: process.pid,
    tools: Array.isArray(tools) ? tools : [],
    webServer: webServer === true,
  };
  try {
    mkdirSync(target, { recursive: true });
    writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    return path;
  } catch {
    return null;
  }
}
