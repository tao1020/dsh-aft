import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_RECENT, recordCall, registerTools, snapshot } from "../lib/stats.js";

test("registerTools records the tool list and resets the ledger", () => {
  registerTools(["aft_outline", "aft_search"]);
  recordCall({ tool: "aft_outline", ok: true, ms: 1 });
  registerTools(["aft_outline"]);

  const snapshotAfterReload = snapshot();
  assert.deepEqual(snapshotAfterReload.tools.map((tool) => tool.name), ["aft_outline"]);
  assert.equal(snapshotAfterReload.total, 0);
  assert.equal(snapshotAfterReload.failures, 0);
  assert.deepEqual(snapshotAfterReload.recent, []);
  assert.match(snapshotAfterReload.registeredAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("recordCall keeps a bounded recent list and per-tool counters", () => {
  registerTools(["aft_outline", "aft_search"]);
  const startedAt = 1_000_000;
  for (let index = 0; index < 45; index += 1) {
    recordCall({
      at: startedAt + index,
      tool: "aft_outline",
      root: "/repo",
      command: "outline",
      ok: index % 3 !== 0,
      ms: index,
      code: index % 3 === 0 ? "timeout" : null,
      message: index % 3 === 0 ? "too slow" : null,
    });
  }

  const data = snapshot();
  assert.equal(data.total, 45);
  assert.equal(data.failures, 15);
  assert.equal(data.recent.length, MAX_RECENT);
  assert.equal(data.recent[0].at, startedAt + 44, "newest call comes first");

  const outline = data.tools.find((tool) => tool.name === "aft_outline");
  assert.equal(outline.calls, 45);
  assert.equal(outline.failures, 15);
  assert.equal(outline.lastAt, startedAt + 44);
  assert.equal(outline.lastOk, true);
  assert.equal(outline.lastCode, null);

  const search = data.tools.find((tool) => tool.name === "aft_search");
  assert.deepEqual(search, {
    name: "aft_search",
    calls: 0,
    failures: 0,
    lastAt: null,
    lastOk: null,
    lastCode: null,
  });
});

test("snapshot survives JSON round-tripping without process objects", () => {
  registerTools(["aft_zoom"]);
  recordCall({ tool: "aft_zoom", ok: false, ms: 3, code: "error", message: "nope" });

  const data = snapshot();
  assert.deepEqual(JSON.parse(JSON.stringify(data)), data);
  assert.equal(data.recent[0].message, "nope");
});

test("recordCall truncates a long error message", () => {
  registerTools(["aft_zoom"]);
  recordCall({ tool: "aft_zoom", ok: false, message: "x".repeat(1000) });
  assert.equal(snapshot().recent[0].message.length, 500);
});

test("writeReceipt records the registration without touching the real home", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { writeReceipt } = await import("../lib/stats.js");

  const dir = mkdtempSync(join(tmpdir(), "aft-receipt-"));
  try {
    const path = writeReceipt({ tools: ["aft_outline"], webServer: true, dir });
    assert.equal(path, join(dir, "receipt.json"));
    const receipt = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(receipt.tools, ["aft_outline"]);
    assert.equal(receipt.webServer, true);
    assert.equal(receipt.pid, process.pid);
    assert.match(receipt.at, /^\d{4}-\d{2}-\d{2}T/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
