import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Line-delimited JSON framing used by the AFT standalone transport. */
const LINE_BREAK = "\n";
/** Keep only the tail of stderr: it is diagnostic, not content. */
const STDERR_TAIL_CHARS = 4000;
/** How AFT labels this harness in its own state and logs. */
const DEFAULT_HARNESS = "mcp:dsh";
/** Download cache entries are `v0.70.0`; tolerate a bare `0.70.0` too. */
const CACHE_VERSION = /^v?(\d+\.\d+\.\d+(?:[-+].*)?)$/;

/**
 * Locate the `aft` executable without running it.
 *
 * Order: explicit override, the download cache newer versions land in, PATH.
 * Returns the first candidate that exists.
 */
export function resolveBinary(options = {}) {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const candidates = binaryCandidates(env, home);
  const found = candidates.find((path) => isFile(path));
  if (found) return found;
  throw new Error(
    `AFT binary not found. Install it with \`npx @cortexkit/aft doctor --fix\`, ` +
      `or set the binary config option or AFT_BINARY. Home: ${home}. ` +
      `Looked in: ${candidates.join(", ") || "(nowhere)"}`,
  );
}

/** Candidate paths in lookup order; exported for tests and diagnostics. */
export function binaryCandidates(env = process.env, home = homedir()) {
  const list = [];
  if (env.AFT_BINARY) list.push(env.AFT_BINARY);
  for (const version of cachedVersions(home)) {
    list.push(join(home, ".cache", "aft", "bin", version, exeName()));
  }
  for (const dir of (env.PATH ?? "").split(":")) {
    if (dir) list.push(join(dir, exeName()));
  }
  return [...new Set(list)];
}

/**
 * Locate the binary for display, without throwing when it is missing.
 *
 * Uses the same lookup order and cache rules as `resolveBinary`, so the
 * dashboard never disagrees with what a tool call would actually spawn. When
 * the download cache provides the path, its directory name is reported as the
 * version (`/…/bin/v0.70.0/aft` → `v0.70.0`); a PATH build has no version.
 *
 * @param {{binary?: string, env?: NodeJS.ProcessEnv, home?: string}} [options]
 * @returns {{path: string|null, version: string|null, found: boolean}}
 */
export function resolveBinaryInfo(options = {}) {
  const pinned = typeof options.binary === "string" ? options.binary.trim() : "";
  if (pinned) {
    return isFile(pinned)
      ? { path: pinned, version: binaryVersion(pinned), found: true }
      : { path: pinned, version: null, found: false };
  }
  let path;
  try {
    path = resolveBinary(options);
  } catch {
    return { path: null, version: null, found: false };
  }
  return { path, version: binaryVersion(path), found: true };
}

/** `/…/bin/v0.70.0/aft` → `v0.70.0`; a PATH build has no version segment. */
function binaryVersion(path) {
  const match = /[\\/]bin[\\/](v?\d+\.\d+\.\d+(?:[-+][^\\/]*)?)[\\/]/.exec(path);
  return match?.[1] ?? null;
}

function exeName() {
  return process.platform === "win32" ? "aft.exe" : "aft";
}

/** Cached download versions, newest first, tolerating any layout errors. */
function cachedVersions(home) {
  const dir = join(home, ".cache", "aft", "bin");
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((name) => CACHE_VERSION.test(name))
    .sort((a, b) => compareVersions(versionNumber(b), versionNumber(a)));
}

/** `v0.70.0` → `0.70.0`, so numeric comparison ignores the prefix. */
function versionNumber(name) {
  return CACHE_VERSION.exec(name)?.[1] ?? "0";
}

function compareVersions(a, b) {
  const split = (value) =>
    value.split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
  const left = split(a);
  const right = split(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * One long-lived AFT process per project root.
 *
 * AFT resolves relative targets against its own working directory and keeps its
 * parse trees warm, so requests for a root reuse the process and requests for
 * different roots get their own. Every process is configured before its first
 * tool call: AFT refuses index-backed commands until it knows the project root
 * and harness. A process that dies, times out, or idles out is dropped; the
 * next request starts a fresh one.
 */
export class AftPool {
  #binaryPath;
  #harness;
  #indexes;
  #storageDir;
  #entries = new Map();
  #sequence = 0;
  #idleTimeoutMs;
  #timeoutMs;
  #disposed = false;

  constructor({
    binaryPath,
    harness = DEFAULT_HARNESS,
    indexes = { trigram: true, callgraph: true },
    storageDir,
    idleTimeoutMs = 600_000,
    timeoutMs = 120_000,
  }) {
    this.#binaryPath = binaryPath;
    this.#harness = harness;
    this.#indexes = indexes;
    this.#storageDir = storageDir;
    this.#idleTimeoutMs = idleTimeoutMs;
    this.#timeoutMs = timeoutMs;
  }

  /**
   * Run one `tool_call` and resolve with the raw AFT response object.
   *
   * Rejects on transport failure, timeout, or cancellation; a response with
   * `success: false` resolves so the caller can map AFT's error code.
   */
  async call({ root, name, arguments: args, sessionId, signal, timeoutMs }) {
    if (this.#disposed) throw new Error("AFT pool is disposed.");
    const entry = this.#acquire(root);
    entry.lastCallAt = Date.now();
    entry.calls += 1;
    try {
      await entry.ready;

      const id = `${process.pid}-${(this.#sequence += 1)}`;
      const frame = { id, command: "tool_call", name, arguments: args ?? {} };
      if (sessionId) frame.session_id = sessionId;
      const response = await this.#exchange(entry, id, frame, timeoutMs ?? this.#timeoutMs, signal);
      if (response.success !== true) {
        entry.failures += 1;
        entry.lastError = `${response.code ?? "error"}: ${response.message ?? "AFT refused the call"}`;
      }
      return response;
    } catch (error) {
      entry.failures += 1;
      entry.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  /**
   * Describe the live processes for the dashboard.
   *
   * A pure JSON snapshot: no child process objects, no timers. An entry whose
   * process has already exited reports `pid: null` rather than a stale pid.
   */
  describe() {
    const roots = [];
    for (const [root, entry] of this.#entries) {
      roots.push({
        root,
        pid: entry.alive ? (entry.child?.pid ?? null) : null,
        startedAt: entry.startedAt ?? null,
        lastCallAt: entry.lastCallAt ?? null,
        calls: entry.calls,
        failures: entry.failures,
        lastError: entry.lastError,
        pending: entry.pending.size,
      });
    }
    return { total: roots.length, roots };
  }

  dispose() {
    this.#disposed = true;
    for (const root of [...this.#entries.keys()]) this.#discard(root);
  }

  #acquire(root) {
    const existing = this.#entries.get(root);
    if (existing && existing.alive) return this.#touch(root, existing);

    const child = spawn(this.#binaryPath, [], {
      cwd: root,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    });
    const entry = {
      child,
      alive: true,
      buffer: "",
      stderr: "",
      pending: new Map(),
      idle: undefined,
      ready: null,
      startedAt: Date.now(),
      lastCallAt: null,
      calls: 0,
      failures: 0,
      lastError: null,
    };
    this.#entries.set(root, entry);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => this.#onStdout(root, entry, chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      entry.stderr = (entry.stderr + chunk).slice(-STDERR_TAIL_CHARS);
    });
    child.on("error", (error) => this.#fail(root, entry, error));
    child.on("exit", (code, sig) => {
      this.#fail(
        root,
        entry,
        new Error(
          `AFT exited (${sig ?? `code ${code}`}).${entry.stderr ? ` ${entry.stderr.trim().split("\n").slice(-3).join(" | ")}` : ""}`,
        ),
      );
      if (this.#entries.get(root) === entry) this.#entries.delete(root);
    });

    entry.ready = this.#configure(root, entry);
    // A call awaits `ready`, but an unwatched rejection here must not crash the
    // host between calls.
    entry.ready.catch(() => {});
    return this.#touch(root, entry);
  }

  /** Configure the process before any tool call; AFT gates indexes on this. */
  async #configure(root, entry) {
    const id = `${process.pid}-configure-${(this.#sequence += 1)}`;
    const frame = {
      id,
      command: "configure",
      harness: this.#harness,
      project_root: root,
      config: [
        {
          tier: "user",
          source: "<dsh-aft>",
          doc: JSON.stringify({ indexes: this.#indexes }),
        },
      ],
    };
    if (this.#storageDir) frame.storage_dir = this.#storageDir;
    const response = await this.#exchange(entry, id, frame, this.#timeoutMs);
    if (response.success !== true) {
      const error = new Error(
        `AFT configure failed: ${response.code ?? "error"}: ${response.message ?? "unknown reason"}`,
      );
      this.#fail(root, entry, error);
      throw error;
    }
  }

  #exchange(entry, id, frame, timeoutMs, signal) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.pending.delete(id);
        reject(
          new Error(
            `AFT did not answer ${frame.name ?? frame.command} within ${timeoutMs} ms. ` +
              `It may still be building its index; retry, or raise timeoutMs.`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();

      const onAbort = () => {
        entry.pending.delete(id);
        clearTimeout(timer);
        reject(signal?.reason instanceof Error ? signal.reason : new Error("AFT call aborted."));
      };

      entry.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          signal?.removeEventListener?.("abort", onAbort);
          resolve(value);
        },
        reject: (cause) => {
          clearTimeout(timer);
          signal?.removeEventListener?.("abort", onAbort);
          reject(cause);
        },
      });

      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener?.("abort", onAbort, { once: true });

      entry.child.stdin.write(`${JSON.stringify(frame)}${LINE_BREAK}`, (error) => {
        if (error) {
          entry.pending.delete(id);
          reject(new Error(`AFT stdin write failed: ${error.message}`));
        }
      });
    });
  }

  /** Reset the idle timer; a process with a call in flight is never idle. */
  #touch(root, entry) {
    if (entry.idle) clearTimeout(entry.idle);
    entry.idle = undefined;
    if (entry.pending.size > 0) return entry;
    entry.idle = setTimeout(() => this.#discard(root), this.#idleTimeoutMs);
    entry.idle.unref?.();
    return entry;
  }

  #discard(root) {
    const entry = this.#entries.get(root);
    if (!entry) return;
    this.#entries.delete(root);
    if (entry.idle) clearTimeout(entry.idle);
    entry.alive = false;
    try {
      entry.child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
    for (const [, pending] of entry.pending) pending.reject(new Error("AFT process stopped."));
    entry.pending.clear();
  }

  #fail(root, entry, error) {
    if (!entry.alive) return;
    entry.alive = false;
    if (entry.idle) clearTimeout(entry.idle);
    if (this.#entries.get(root) === entry) this.#entries.delete(root);
    for (const [, pending] of entry.pending) pending.reject(error);
    entry.pending.clear();
    // A process that misbehaved while still running must not outlive the pool:
    // its stdin stays open, so it would never exit on its own.
    try {
      entry.child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }

  #onStdout(root, entry, chunk) {
    entry.buffer += chunk;
    let index;
    while ((index = entry.buffer.indexOf(LINE_BREAK)) !== -1) {
      const line = entry.buffer.slice(0, index).trim();
      entry.buffer = entry.buffer.slice(index + 1);
      if (!line) continue;
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        // AFT only writes protocol frames to stdout; a parse failure means the
        // stream is corrupt, so stop trusting this process.
        this.#fail(root, entry, new Error(`AFT wrote a non-JSON line: ${line.slice(0, 200)}`));
        return;
      }
      const pending = entry.pending.get(frame.id);
      if (!pending) continue;
      entry.pending.delete(frame.id);
      pending.resolve(frame);
      this.#touch(root, entry);
    }
  }
}
