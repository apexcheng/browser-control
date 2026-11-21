import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { BrowserRuntime } from "../src/runtime.js";

const idleMs = 100;

function setup(t: TestContext, urls: string[], timeout = idleMs) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 });
  const runtime = new BrowserRuntime(timeout, "keep-one") as any;
  const closed: string[] = [];
  const pages = urls.map((url) => ({
    url: () => url,
    isClosed: () => closed.includes(url),
    close: async () => { closed.push(url); },
  }));
  const context = { pages: () => pages.filter((page) => !page.isClosed()) };
  runtime.context = context;
  runtime.stopContext = async () => { assert.fail("idle tab cleanup must not stop Chrome"); };
  runtime.ensureContext = async () => { assert.fail("idle tab cleanup must not start Chrome"); };
  runtime.noteActivity();
  t.after(() => runtime.clearIdleTimer());
  return { runtime, pages, context, closed };
}

async function flush() {
  for (let i = 0; i < 25; i++) await Promise.resolve();
}

for (const urls of [[], ["about:blank"], ["https://example.test/keep"]]) {
  test(`Mac idle cleanup keeps Chrome and leaves ${urls.length} existing page(s) untouched`, async (t) => {
    const { runtime, context, closed } = setup(t, urls);
    t.mock.timers.tick(idleMs * 10);
    await flush();
    assert.deepEqual(closed, []);
    assert.equal(runtime.context, context);
  });
}

test("Mac idle cleanup after one full interval keeps original nonblank page object", async (t) => {
  const { runtime, pages, context, closed } = setup(t, [
    "about:blank", "https://example.test/keep", "https://example.test/extra",
  ]);
  t.mock.timers.tick(idleMs - 1);
  await runtime.status(); // A status probe must not shift the deadline.
  await flush();
  assert.deepEqual(closed, []);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(closed, ["about:blank", "https://example.test/extra"]);
  assert.deepEqual(context.pages(), [pages[1]]);
  assert.equal(runtime.context, context);
});

test("Mac idle cleanup is disabled when the timer is zero", async (t) => {
  const { closed } = setup(t, ["about:blank", "https://example.test/extra"], 0);
  t.mock.timers.tick(idleMs * 10);
  await flush();
  assert.deepEqual(closed, []);
});

test("active batch and its completion reset the full idle interval before pruning", async (t) => {
  const { runtime, closed } = setup(t, ["about:blank", "https://example.test/keep"]);
  let finish!: () => void;
  runtime.batchOperation = () => new Promise<void>((resolve) => { finish = resolve; });
  const operation = runtime.batch({ actions: [] });
  t.mock.timers.tick(4 * idleMs);
  await flush();
  assert.deepEqual(closed, []);
  finish();
  await operation;
  t.mock.timers.tick(idleMs - 1);
  await flush();
  assert.deepEqual(closed, []);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(closed, ["about:blank"]);
});

test("a request arriving during the first close cancels remaining closes", async (t) => {
  const { runtime, pages, context, closed } = setup(t, [
    "https://example.test/keep", "https://example.test/closing", "https://example.test/target",
  ]);
  let finish!: () => void;
  pages[1].close = () => new Promise<void>((resolve) => {
    finish = () => { closed.push(pages[1].url()); resolve(); };
  });
  t.mock.timers.tick(idleMs);
  await flush();
  let started = false;
  runtime.batchOperation = async () => {
    started = true;
    assert.ok(context.pages().includes(pages[2]));
  };
  const request = runtime.batch({ actions: [] });
  await flush();
  assert.equal(started, false);
  finish();
  await request;
  assert.equal(started, true);
  assert.deepEqual(closed, ["https://example.test/closing"]);
});
