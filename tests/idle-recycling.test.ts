import assert from "node:assert/strict";
import test from "node:test";
import { BrowserRuntime } from "../src/runtime.js";

test("a timed-out close prevents a second Chrome launch until the old close completes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 });
  const runtime = new BrowserRuntime(0) as any;
  let resolveClose!: () => void;
  const closing = new Promise<void>((resolve) => { resolveClose = resolve; });
  const context = { close: () => closing, pages: () => [] };
  runtime.context = context;
  runtime.releaseOwner = async () => undefined;
  const stopped = runtime.stopContext({ timeoutMs: 20 });
  const rejected = assert.rejects(stopped, /did not close/);
  t.mock.timers.tick(20);
  await rejected;
  let launched = false;
  runtime.launch = async () => { launched = true; return context; };
  const restarted = runtime.ensureContext();
  for (let i = 0; i < 25; i++) await Promise.resolve();
  assert.equal(launched, false);
  assert.equal((await runtime.status()).closing, true);
  resolveClose();
  assert.equal(await restarted, context);
  assert.equal(launched, true);
  assert.equal((await runtime.status()).closing, false);
});
