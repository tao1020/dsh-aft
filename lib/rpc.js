/**
 * Loopback JSON endpoint behind the AFT dashboard.
 *
 * One route, POST only, JSON body `{method: "status" | "selftest"}`. It exists
 * so the panel never needs filesystem or process access: everything it shows
 * is assembled here from the pool, the binary resolver and the call ledger.
 *
 * Security mirrors the rest of the host's same-origin endpoints: a request
 * must come from loopback and, when it carries an Origin, that Origin must
 * match the Host it was sent to. Writes are impossible; both methods are
 * read-only.
 */

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const PACKAGE = require("../package.json");

const ROUTE_PATH = "/api/dsh-aft";
const METHODS = new Set(["status", "selftest"]);
/** A dashboard request is a tiny JSON object; anything larger is a mistake. */
const MAX_BODY_BYTES = 64 * 1024;
/** The panel renders at most this many recent calls. */
const RECENT_LIMIT = 20;
/** AFT prose can be long; the panel only needs the head of it. */
const TEXT_LIMIT = 4000;

/**
 * Register the status endpoint.
 *
 * @param {object} ctx Plugin context; the web server is looked up opportunistically.
 * @param {object} runtime
 * @param {() => {binary: object, pool: object}} runtime.describe Current binary and pool state.
 * @param {Array<{name: string, description: string}>} runtime.tools Registered tool metadata.
 * @param {{snapshot: () => object}} runtime.statsApi Call ledger.
 * @param {() => Promise<object>} [runtime.selftest] Runs one AFT `status` call.
 * @returns {(() => void)|undefined} Disposer, or undefined when no web server exists.
 */
export function registerRpc(ctx, { describe, tools, statsApi, selftest } = {}) {
  const webServer = ctx?.get?.("webServer") ?? ctx?.webServer;
  if (!webServer || typeof webServer.register !== "function") {
    ctx?.logger?.warn?.("dsh-aft: webServer is unavailable; the AFT dashboard stays offline.");
    return undefined;
  }

  const handler = async (req, res) => {
    try {
      if (!trustedRequest(req, webServer)) {
        return fail(res, 403, "forbidden", "Only same-origin loopback requests may read AFT status.");
      }
      if (req.method !== "POST") {
        return fail(res, 405, "method_not_allowed", "Use POST with a JSON body.");
      }
      const pathname = pathOf(req.url);
      if (pathname !== ROUTE_PATH) {
        return fail(res, 404, "not_found", `Unknown path: ${pathname || "/"}.`);
      }

      const body = await readBody(req);
      const method = typeof body.method === "string" ? body.method : "";
      if (!METHODS.has(method)) {
        return fail(res, 404, "unknown_method", `Unknown method: ${method || "(missing)"}.`);
      }

      const value = method === "status" ? await statusPayload(describe, tools, statsApi) : await selftestPayload(selftest);
      sendJson(res, 200, { ok: true, value });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          /* response already gone */
        }
        return;
      }
      fail(res, status, "rpc_failed", message);
    }
  };

  const dispose = webServer.register({ kind: "prefix", path: ROUTE_PATH, handler });
  return typeof dispose === "function" ? dispose : () => {};
}

/**
 * Assemble everything the dashboard shows.
 *
 * `describe()` owns binary + pool facts; `statsApi.snapshot()` owns counters.
 * Per-tool rows are merged from the registration metadata and the ledger so a
 * tool that was never called still appears with zeroed counters.
 */
async function statusPayload(describe, tools, statsApi) {
  const snapshot = statsApi?.snapshot?.() ?? {};
  const described = (await describe?.()) ?? {};
  const counters = new Map((snapshot.tools ?? []).map((tool) => [tool.name, tool]));
  const metas = Array.isArray(tools) ? tools : [];

  const pluginTools = metas.map((meta) => {
    const counter = counters.get(meta.name) ?? {};
    return {
      name: meta.name,
      description: meta.description ?? "",
      calls: Number.isFinite(counter.calls) ? counter.calls : 0,
      failures: Number.isFinite(counter.failures) ? counter.failures : 0,
      lastAt: Number.isFinite(counter.lastAt) ? counter.lastAt : null,
      lastOk: typeof counter.lastOk === "boolean" ? counter.lastOk : null,
      lastCode: typeof counter.lastCode === "string" ? counter.lastCode : null,
    };
  });

  return {
    plugin: {
      name: PACKAGE.name,
      version: PACKAGE.version,
      registeredAt: typeof snapshot.registeredAt === "string" ? snapshot.registeredAt : null,
      toolCount: pluginTools.length,
      tools: pluginTools,
    },
    binary: normalizeBinary(described.binary),
    pool: normalizePool(described.pool),
    stats: {
      total: Number.isFinite(snapshot.total) ? snapshot.total : 0,
      failures: Number.isFinite(snapshot.failures) ? snapshot.failures : 0,
      recent: (Array.isArray(snapshot.recent) ? snapshot.recent : []).slice(0, RECENT_LIMIT).map(normalizeCall),
    },
  };
}

/**
 * Run one AFT `status` call through the pool and report a display-ready result.
 *
 * The upstream implementation never rejects; a transport failure or a missing
 * binary is a normal `ok: false` outcome for the panel.
 */
async function selftestPayload(selftest) {
  if (typeof selftest !== "function") {
    throw httpError(503, "Self-test is unavailable: the AFT tools are not registered.");
  }
  const result = (await selftest()) ?? {};
  return {
    ok: result.ok === true,
    ms: Number.isFinite(result.ms) ? result.ms : null,
    text: typeof result.text === "string" ? result.text.slice(0, TEXT_LIMIT) : "",
    code: typeof result.code === "string" ? result.code : null,
    message: typeof result.message === "string" ? result.message : null,
  };
}

function normalizeBinary(binary) {
  const value = binary ?? {};
  return {
    path: typeof value.path === "string" ? value.path : null,
    version: typeof value.version === "string" ? value.version : null,
    found: value.found === true,
  };
}

function normalizePool(pool) {
  const value = pool ?? {};
  const roots = Array.isArray(value.roots) ? value.roots : [];
  return {
    total: Number.isFinite(value.total) ? value.total : roots.length,
    roots: roots.map((entry) => ({
      root: typeof entry.root === "string" ? entry.root : "",
      pid: Number.isInteger(entry.pid) ? entry.pid : null,
      startedAt: Number.isFinite(entry.startedAt) ? entry.startedAt : null,
      lastCallAt: Number.isFinite(entry.lastCallAt) ? entry.lastCallAt : null,
      calls: Number.isFinite(entry.calls) ? entry.calls : 0,
      failures: Number.isFinite(entry.failures) ? entry.failures : 0,
      lastError: typeof entry.lastError === "string" ? entry.lastError : null,
      pending: Number.isFinite(entry.pending) ? entry.pending : 0,
    })),
  };
}

function normalizeCall(record) {
  const value = record ?? {};
  return {
    at: Number.isFinite(value.at) ? value.at : null,
    tool: typeof value.tool === "string" ? value.tool : "unknown",
    root: typeof value.root === "string" ? value.root : null,
    command: typeof value.command === "string" ? value.command : null,
    ok: value.ok === true,
    ms: Number.isFinite(value.ms) ? value.ms : null,
    code: typeof value.code === "string" ? value.code : null,
    message: typeof value.message === "string" ? value.message : null,
  };
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function pathOf(url) {
  const raw = typeof url === "string" ? url : "";
  const query = raw.indexOf("?");
  return query === -1 ? raw : raw.slice(0, query);
}

/**
 * Host and Origin must both point at this machine and at each other.
 *
 * A same-origin browser POST normally carries both; a request with no Origin
 * is still accepted when its Host is loopback, because non-browser callers
 * (curl, tests) legitimately omit it. A cross-site page cannot forge either
 * header, so this stops drive-by reads without breaking local clients.
 */
function trustedRequest(req, webServer) {
  const hostHeader = req.headers?.host;
  const host = hostnameOf(hostHeader);
  if (!host) return false;

  const serverHost = hostnameOf(webServer?.host) ?? "127.0.0.1";
  if (!isLoopback(host) && host !== serverHost) return false;

  const origin = req.headers?.origin;
  if (!origin) return true;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (!isLoopback(parsed.hostname) && parsed.hostname !== serverHost) return false;
  return parsed.host === hostHeader;
}

function hostnameOf(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const raw = value.trim();
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end === -1 ? raw : raw.slice(1, end);
  }
  const colon = raw.indexOf(":");
  return colon === -1 ? raw : raw.slice(0, colon);
}

function isLoopback(host) {
  if (typeof host !== "string") return false;
  const value = host.toLowerCase();
  return value === "localhost" || value === "127.0.0.1" || value === "::1";
}

/** Read a bounded JSON object body; an empty body is `{}`. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers?.["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      reject(httpError(413, "Request body is too large."));
      return;
    }

    const chunks = [];
    let size = 0;
    let settled = false;

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        settle(reject, httpError(413, "Request body is too large."));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        settle(resolve, {});
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        settle(reject, httpError(400, "Body must be JSON."));
        return;
      }
      settle(resolve, parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {});
    });
    req.on("error", (error) => settle(reject, error));
  });
}

function sendJson(res, status, value) {
  const payload = JSON.stringify(value);
  res.writeHead?.(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end?.(payload);
}

function fail(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } });
}
