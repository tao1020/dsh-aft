#!/usr/bin/env node
/**
 * Test double for the AFT binary: speaks the same line-delimited JSON on stdio
 * so the pool's framing, dispatch and failure paths run without a real build.
 *
 * Protocol echo only. No argument parsing, no index, no parsing of code.
 */
import { createInterface } from "node:readline";

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

input.on("line", (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    process.stderr.write(`not json: ${line.slice(0, 80)}\n`);
    return;
  }

  if (request.command === "configure") {
    respond({ id: request.id, success: true, complete: true, text: "configured" });
    return;
  }

  switch (request.name) {
    case "die":
      process.stderr.write("dying on request\n");
      process.exit(7);
      break;
    case "hang":
      // Deliberately never answer: exercises the per-call timeout.
      break;
    case "reject":
      respond({ ...base(request), success: false, code: "invalid_request", message: "denied on purpose" });
      break;
    case "noise":
      process.stdout.write("this is not a protocol frame\n");
      break;
    case "slow": {
      const timer = setTimeout(() => respond(base(request)), 120);
      timer.unref?.();
      break;
    }
    default:
      respond({ ...base(request), text: `pong ${request.name} ${process.pid}`, complete: true });
  }
});

function base(request) {
  return { id: request.id, success: true, complete: true };
}

function respond(frame) {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}
