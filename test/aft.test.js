import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AftPool, binaryCandidates, resolveBinary, resolveBinaryInfo } from "../lib/aft.js";
import { registerAftTools } from "../lib/tools.js";
import { apply } from "../index.js";

const fixture = fileURLToPath(new URL("./fixtures/fake-aft.js", import.meta.url));

/** The pool spawns the binary directly, so the fixture needs its exec bit. */
async function fakeBinary() {
  await chmod(fixture, 0o755);
  return fixture;
}

async function tempDir() {
  return await mkdtemp(join(tmpdir(), "dsh-aft-test-"));
}

test("binaryCandidates puts the override first and PATH last", () => {
  const candidates = binaryCandidates({ AFT_BINARY: "/opt/aft", PATH: "/usr/bin:/bin" }, "/home/x");
  assert.equal(candidates[0], "/opt/aft");
  assert.ok(candidates.includes("/usr/bin/aft"));
  assert.equal(candidates.at(-1), "/bin/aft");
});

test("binaryCandidates ignores a home without a download cache", () => {
  assert.deepEqual(binaryCandidates({ PATH: "" }, "/tmp/home"), []);
});

test("binaryCandidates reads the v-prefixed download cache, newest first", async () => {
  const home = await tempDir();
  try {
    for (const version of ["v0.9.0", "v0.10.1"]) {
      await mkdir(join(home, ".cache", "aft", "bin", version), { recursive: true });
      await writeFile(join(home, ".cache", "aft", "bin", version, "aft"), "#!/bin/sh\n");
    }
    await mkdir(join(home, ".cache", "aft", "bin", "not-a-version"), { recursive: true });
    assert.deepEqual(binaryCandidates({ PATH: "" }, home), [
      join(home, ".cache", "aft", "bin", "v0.10.1", "aft"),
      join(home, ".cache", "aft", "bin", "v0.9.0", "aft"),
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("resolveBinary returns the override when the file exists", async () => {
  const dir = await tempDir();
  try {
    const path = join(dir, "aft");
    await writeFile(path, "#!/bin/sh\n");
    await chmod(path, 0o755);
    assert.equal(resolveBinary({ env: { AFT_BINARY: path, PATH: "" }, home: dir }), path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveBinary explains where it looked", () => {
  assert.throws(
    () => resolveBinary({ env: { PATH: "/definitely/not/here" }, home: "/definitely/not/home" }),
    (error) => /AFT binary not found/.test(error.message) && /Looked in:/.test(error.message),
  );
});

test("AftPool configures once, then answers calls over one process per root", async () => {
  const binary = await fakeBinary();
  const pool = new AftPool({ binaryPath: binary, timeoutMs: 2000 });
  try {
    const first = await pool.call({ root: process.cwd(), name: "outline", arguments: { target: "x.js" } });
    const second = await pool.call({ root: process.cwd(), name: "inspect", arguments: {} });
    assert.match(first.text, /^pong outline \d+$/);
    assert.equal(first.text.split(" ").at(-1), second.text.split(" ").at(-1));
  } finally {
    pool.dispose();
  }
});

test("AftPool surfaces refusals without throwing", async () => {
  const binary = await fakeBinary();
  const pool = new AftPool({ binaryPath: binary, timeoutMs: 2000 });
  try {
    const frame = await pool.call({ root: process.cwd(), name: "reject", arguments: {} });
    assert.deepEqual(
      { success: frame.success, code: frame.code, message: frame.message },
      { success: false, code: "invalid_request", message: "denied on purpose" },
    );
  } finally {
    pool.dispose();
  }
});

test("AftPool times out a silent call", async () => {
  const binary = await fakeBinary();
  const pool = new AftPool({ binaryPath: binary, timeoutMs: 2000 });
  try {
    await assert.rejects(
      pool.call({ root: process.cwd(), name: "hang", arguments: {}, timeoutMs: 120 }),
      /did not answer hang within 120 ms/,
    );
  } finally {
    pool.dispose();
  }
});

test("AftPool honors cancellation", async () => {
  const binary = await fakeBinary();
  const pool = new AftPool({ binaryPath: binary, timeoutMs: 2000 });
  const controller = new AbortController();
  try {
    const pending = pool.call({ root: process.cwd(), name: "hang", arguments: {}, signal: controller.signal });
    setTimeout(() => controller.abort(new Error("stopped by test")), 30);
    await assert.rejects(pending, /stopped by test/);
  } finally {
    pool.dispose();
  }
});

test("AftPool recovers after the process exits", async () => {
  const binary = await fakeBinary();
  const pool = new AftPool({ binaryPath: binary, timeoutMs: 2000 });
  try {
    // The fixture exits on the very first frame, which is the configure
    // handshake: the surviving call must start a fresh process.
    await assert.rejects(pool.call({ root: process.cwd(), name: "die", arguments: {} }), /AFT exited/);
    const frame = await pool.call({ root: process.cwd(), name: "outline", arguments: {} });
    assert.equal(frame.success, true);
  } finally {
    pool.dispose();
  }
});

test("AftPool refuses to trust a corrupt stdout stream", async () => {
  const binary = await fakeBinary();
  const pool = new AftPool({ binaryPath: binary, timeoutMs: 2000 });
  try {
    await assert.rejects(
      pool.call({ root: process.cwd(), name: "noise", arguments: {}, timeoutMs: 2000 }),
      /non-JSON/,
    );
  } finally {
    pool.dispose();
  }
});

/** Register the tools against a recording pool and return them by name. */
function registredTools(poolResponse = () => ({ success: true, text: "ok" })) {
  const calls = [];
  const tools = new Map();
  const ctx = {
    tools: {
      register(tool) {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
  };
  registerAftTools(ctx, {
    scope: (tool) => ctx.tools.register(tool),
    poolFor: () => ({
      call: async (request) => {
        calls.push(request);
        return poolResponse(request);
      },
    }),
    resolveRoot: () => "/repo",
    timeoutMs: 5000,
  });
  return { tools, calls };
}

test("registerAftTools registers the five read-only tools", () => {
  const { tools } = registredTools();
  assert.deepEqual([...tools.keys()].sort(), [
    "aft_callgraph",
    "aft_inspect",
    "aft_outline",
    "aft_search",
    "aft_zoom",
  ]);
  assert.deepEqual(tools.get("aft_search").output.render({}, { text: "hit" }), [
    { type: "text", text: "hit" },
  ]);
});

test("aft_callgraph translates op to the wire command and validates its params", async () => {
  const { tools, calls } = registredTools();
  const tool = tools.get("aft_callgraph");
  await tool.execute(
    { op: "trace_to_symbol", file: "src/a.ts", symbol: "a", toSymbol: "b", toFile: "src/b.ts" },
    {},
  );
  assert.equal(calls[0].name, "trace_to_symbol");
  assert.deepEqual(calls[0].arguments, {
    file: "src/a.ts",
    symbol: "a",
    toSymbol: "b",
    toFile: "src/b.ts",
  });
  await assert.rejects(tool.execute({ op: "trace_to", file: "a", symbol: "b" }, {}), /requires toSymbol/);
  await assert.rejects(tool.execute({ op: "trace_data", file: "a", symbol: "b" }, {}), /requires expression/);
  await assert.rejects(tool.execute({ op: "nope", file: "a", symbol: "b" }, {}), /op must be one of/);
});

test("tools report AFT refusals as tool errors", async () => {
  const { tools, calls } = registredTools(() => ({
    success: false,
    code: "callgraph_off",
    message: "call graph index is off",
  }));
  await assert.rejects(
    tools.get("aft_search").execute({ query: "find the retry loop" }, {}),
    /aft_search: callgraph_off: call graph index is off/,
  );
  assert.deepEqual(calls[0].arguments, { query: "find the retry loop" });
  assert.equal(calls[0].root, "/repo");
});

test("apply registers tools without the optional working-directory service", () => {
  const tools = new Map();
  const ctx = new Proxy(
    {
      tools: {
        register(tool) {
          tools.set(tool.name, tool);
          return () => tools.delete(tool.name);
        },
      },
      effect(fn) {
        return fn();
      },
    },
    {
      get(target, key) {
        if (key === "workingDirectory") {
          throw new Error('cannot get property "workingDirectory" without inject');
        }
        return target[key];
      },
    },
  );
  apply(ctx, {});
  assert.deepEqual([...tools.keys()].sort(), [
    "aft_callgraph",
    "aft_inspect",
    "aft_outline",
    "aft_search",
    "aft_zoom",
  ]);
});

test("describe reports an empty pool before the first call", () => {
  const pool = new AftPool({ binaryPath: "/nonexistent/aft", idleTimeoutMs: 60_000, timeoutMs: 5_000 });
  assert.deepEqual(pool.describe(), { total: 0, roots: [] });
  pool.dispose();
});

test("describe reports a live process with its pid and counters", async () => {
  const pool = new AftPool({ binaryPath: await fakeBinary(), idleTimeoutMs: 60_000, timeoutMs: 5_000 });
  const root = await tempDir();
  try {
    await pool.call({ root, name: "outline", arguments: { path: "." } });
    const info = pool.describe();
    assert.equal(info.total, 1);
    assert.equal(info.roots.length, 1);
    const [entry] = info.roots;
    assert.equal(entry.root, root);
    assert.ok(Number.isInteger(entry.pid) && entry.pid > 0);
    assert.equal(entry.calls, 1);
    assert.equal(entry.failures, 0);
    assert.equal(entry.pending, 0);
    assert.ok(Number.isFinite(entry.startedAt));
    assert.ok(Number.isFinite(entry.lastCallAt));
  } finally {
    pool.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("describe counts a refusal and keeps the error for display", async () => {
  const pool = new AftPool({ binaryPath: await fakeBinary(), idleTimeoutMs: 60_000, timeoutMs: 5_000 });
  const root = await tempDir();
  try {
    const response = await pool.call({ root, name: "reject", arguments: {} });
    assert.equal(response.success, false);
    const [entry] = pool.describe().roots;
    assert.equal(entry.calls, 1);
    assert.equal(entry.failures, 1);
    assert.match(entry.lastError, /invalid_request/);
  } finally {
    pool.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("resolveBinaryInfo reports a missing binary without throwing", async () => {
  const home = await tempDir();
  try {
    assert.deepEqual(resolveBinaryInfo({ env: {}, home }), { path: null, version: null, found: false });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("resolveBinaryInfo reports the cached version for the dashboard badge", async () => {
  const home = await tempDir();
  try {
    const dir = join(home, ".cache", "aft", "bin", "v0.70.0");
    await mkdir(dir, { recursive: true });
    const binary = join(dir, "aft");
    await writeFile(binary, "#!/bin/sh\nexit 0\n");
    await chmod(binary, 0o755);
    const info = resolveBinaryInfo({ env: {}, home });
    assert.equal(info.found, true);
    assert.equal(info.path, binary);
    assert.equal(info.version, "v0.70.0");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
