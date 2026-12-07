import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { test } from "node:test";
import { registerRpc } from "../lib/rpc.js";

const require = createRequire(import.meta.url);
const PACKAGE = require("../package.json");

const HOST = "127.0.0.1:65376";
const ORIGIN = "http://127.0.0.1:65376";

/** A minimal IncomingMessage: the handler only reads method, url, headers and the body. */
function request({ method = "POST", url = "/api/dsh-aft", origin = ORIGIN, host = HOST, body } = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host };
  if (origin !== null) stream.headers.origin = origin;
  if (payload) stream.headers["content-length"] = String(Buffer.byteLength(payload));
  return stream;
}

/** A minimal ServerResponse that records what the handler wrote. */
function response() {
  return {
    headersSent: false,
    status: null,
    headers: null,
    body: "",
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(chunk) {
      if (chunk) this.body += chunk;
    },
  };
}

/** A web server fake that captures the registration and exposes its handler. */
function fakeContext() {
  const registered = [];
  let handler = null;
  return {
    registered,
    handler: () => handler,
    ctx: {
      logger: { warn() {} },
      get(name) {
        if (name !== "webServer") return undefined;
        return {
          host: "127.0.0.1",
          register(options) {
            registered.push(options);
            handler = options.handler;
            return () => {};
          },
        };
      },
    },
  };
}

function fakeBackend(overrides = {}) {
  return {
    describe: () => ({
      binary: { path: "/home/x/.cache/aft/bin/v0.70.0/aft", version: "v0.70.0", found: true },
      pool: {
        total: 1,
        roots: [
          {
            root: "/repo",
            pid: 4242,
            startedAt: 1000,
            lastCallAt: 2000,
            calls: 3,
            failures: 1,
            lastError: "AFT exited (code 1)",
            pending: 0,
          },
        ],
      },
    }),
    tools: [
      { name: "aft_outline", description: "Outline" },
      { name: "aft_search", description: "Search" },
    ],
    statsApi: {
      snapshot: () => ({
        registeredAt: "2026-01-01T00:00:00.000Z",
        total: 7,
        failures: 2,
        tools: [{ name: "aft_outline", calls: 5, failures: 2, lastAt: 3000, lastOk: false, lastCode: "timeout" }],
        recent: Array.from({ length: 30 }, (_, index) => ({
          at: index,
          tool: "aft_outline",
          root: "/repo",
          command: "outline",
          ok: index % 2 === 0,
          ms: index,
          code: null,
          message: null,
        })),
      }),
    },
    selftest: async () => ({ ok: true, ms: 12, text: "AFT v0.70.0\nready", code: null, message: null }),
    ...overrides,
  };
}

async function invoke(handler, req) {
  const res = response();
  await handler(req, res);
  return res;
}

function payload(res) {
  return JSON.parse(res.body);
}

test("registerRpc registers the status route and a disposer", () => {
  const { ctx, registered } = fakeContext();
  const dispose = registerRpc(ctx, fakeBackend());
  assert.equal(registered.length, 1);
  assert.equal(registered[0].kind, "prefix");
  assert.equal(registered[0].path, "/api/dsh-aft");
  assert.equal(typeof dispose, "function");
  dispose();
});

test("registerRpc stays offline without a web server", () => {
  const warnings = [];
  const dispose = registerRpc({ get: () => undefined, logger: { warn: (message) => warnings.push(message) } }, {});
  assert.equal(dispose, undefined);
  assert.match(warnings[0], /webServer is unavailable/);
});

test("status returns plugin, binary, pool and stats", async () => {
  const { ctx, handler } = fakeContext();
  registerRpc(ctx, fakeBackend());
  const res = await invoke(handler(), request({ body: { method: "status" } }));

  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /application\/json/);
  const body = payload(res);
  assert.equal(body.ok, true);
  assert.equal(body.value.plugin.name, "dsh-aft");
  assert.equal(body.value.plugin.version, PACKAGE.version);
  assert.equal(body.value.plugin.registeredAt, "2026-01-01T00:00:00.000Z");
  assert.equal(body.value.plugin.toolCount, 2);
  assert.deepEqual(body.value.plugin.tools[0], {
    name: "aft_outline",
    description: "Outline",
    calls: 5,
    failures: 2,
    lastAt: 3000,
    lastOk: false,
    lastCode: "timeout",
  });
  assert.deepEqual(body.value.plugin.tools[1], {
    name: "aft_search",
    description: "Search",
    calls: 0,
    failures: 0,
    lastAt: null,
    lastOk: null,
    lastCode: null,
  });
  assert.deepEqual(body.value.binary, {
    path: "/home/x/.cache/aft/bin/v0.70.0/aft",
    version: "v0.70.0",
    found: true,
  });
  assert.equal(body.value.pool.total, 1);
  assert.equal(body.value.pool.roots[0].pid, 4242);
  assert.equal(body.value.stats.total, 7);
  assert.equal(body.value.stats.failures, 2);
  assert.equal(body.value.stats.recent.length, 20);
  assert.equal(body.value.stats.recent[0].tool, "aft_outline");
});

test("status rejects a non-loopback origin with 403", async () => {
  const { ctx, handler } = fakeContext();
  registerRpc(ctx, fakeBackend());
  const res = await invoke(handler(), request({ origin: "http://evil.example", body: { method: "status" } }));

  assert.equal(res.status, 403);
  assert.equal(payload(res).error.code, "forbidden");
});

test("a GET is rejected with 405", async () => {
  const { ctx, handler } = fakeContext();
  registerRpc(ctx, fakeBackend());
  const res = await invoke(handler(), request({ method: "GET", origin: null }));

  assert.equal(res.status, 405);
  assert.equal(payload(res).error.code, "method_not_allowed");
});

test("an unknown method is rejected with 404", async () => {
  const { ctx, handler } = fakeContext();
  registerRpc(ctx, fakeBackend());
  const res = await invoke(handler(), request({ body: { method: "drop-everything" } }));

  assert.equal(res.status, 404);
  assert.equal(payload(res).error.code, "unknown_method");
});

test("an unknown path is rejected with 404", async () => {
  const { ctx, handler } = fakeContext();
  registerRpc(ctx, fakeBackend());
  const res = await invoke(handler(), request({ url: "/api/other", body: { method: "status" } }));

  assert.equal(res.status, 404);
  assert.equal(payload(res).error.code, "not_found");
});

test("selftest reports the first line, duration and code", async () => {
  const { ctx, handler } = fakeContext();
  registerRpc(ctx, fakeBackend());
  const res = await invoke(handler(), request({ body: { method: "selftest" } }));

  assert.equal(res.status, 200);
  const value = payload(res).value;
  assert.equal(value.ok, true);
  assert.equal(value.ms, 12);
  assert.equal(value.text, "AFT v0.70.0\nready");
  assert.equal(value.code, null);
});

test("selftest failures surface as a failed result, not an HTTP error", async () => {
  const { ctx, handler } = fakeContext();
  registerRpc(
    ctx,
    fakeBackend({
      selftest: async () => ({ ok: false, ms: 4, text: "", code: "transport", message: "binary missing" }),
    }),
  );
  const res = await invoke(handler(), request({ body: { method: "selftest" } }));

  assert.equal(res.status, 200);
  const value = payload(res).value;
  assert.equal(value.ok, false);
  assert.equal(value.code, "transport");
  assert.equal(value.message, "binary missing");
});

test("selftest without a runtime returns 503", async () => {
  const { ctx, handler } = fakeContext();
  registerRpc(ctx, fakeBackend({ selftest: undefined }));
  const res = await invoke(handler(), request({ body: { method: "selftest" } }));

  assert.equal(res.status, 503);
  assert.match(payload(res).error.message, /Self-test is unavailable/);
});
