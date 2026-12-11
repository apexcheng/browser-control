import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { BrowserRuntime } from "../src/runtime.js";

const idleMs = 100;

function setup(t: TestContext, urls: string[], timeout = idleMs) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 });
  const runtime = new BrowserRuntime(timeout) as any;
  const closed: string[] = [];
  const pages = urls.map((url, i) => ({
    url: () => url,
    isClosed: () => closed.includes(url),
    close: async () => { closed.push(url); },
    id: `p_${i}`,
  }));
  const context = { pages: () => pages.filter((page) => !page.isClosed()) };
  runtime.pages.idFor = (page: typeof pages[number]) => page.id;
  runtime.context = context;
  runtime.stopContext = async () => { assert.fail("idle tab cleanup must not stop Chrome"); };
  for (const page of pages) runtime.touchPage(page);
  t.after(() => runtime.clearIdleTimer());
  return { runtime, pages, context, closed };
}

async function flush() {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

for (const urls of [[], ["about:blank"], ["https://example.test/keep"]]) {
  test(`idle maintenance preserves ${urls.length} page(s)`, async (t) => {
    const { runtime, context, closed } = setup(t, urls);
    t.mock.timers.tick(idleMs * 10);
    await flush();
    assert.deepEqual(closed, []);
    assert.equal(runtime.context, context);
  });
}

test("one page's activity does not extend the deadline of any other page", async (t) => {
  const { runtime, pages, context, closed } = setup(t, ["https://example.test/old", "https://example.test/active", "about:blank"]);
  t.mock.timers.tick(idleMs - 1);
  runtime.touchPage(pages[1]);
  await runtime.status();
  await flush();
  assert.deepEqual(closed, []);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(new Set(closed), new Set(["https://example.test/old", "about:blank"]));
  assert.deepEqual(context.pages(), [pages[1]]);
});

test("idle pruning can run while another page is executing a batch", async (t) => {
  const { runtime, pages, closed } = setup(t, ["https://example.test/old", "https://example.test/busy"]);
  runtime.requirePage = async () => ({ id: pages[1].id, page: pages[1] });
  let finish!: () => void;
  runtime.runAction = () => new Promise<void>((resolve) => { finish = resolve; });
  const batch = runtime.batch({ actions: [{ op: "evaluate", expression: "1" }], diagnostics: { on_error: false } });
  await flush();
  t.mock.timers.tick(idleMs);
  await flush();
  assert.deepEqual(closed, ["https://example.test/old"]);
  finish();
  await batch;
  assert.equal(runtime.pageActivity.get(pages[1]), Date.now());
});

test("authentication routes and explicit pins survive until released", async (t) => {
  const { runtime, pages, closed } = setup(t, ["https://auth.example.test/oauth/authorize", "https://example.test/modal", "https://example.test/old"]);
  runtime.protectedPages.add(pages[1]);
  runtime.scheduleIdleCheck();
  t.mock.timers.tick(idleMs);
  await flush();
  assert.deepEqual(closed, ["https://example.test/old"]);
  runtime.protectedPages.delete(pages[1]);
  runtime.touchPage(pages[1]);
  t.mock.timers.tick(idleMs);
  await flush();
  assert.deepEqual(closed, ["https://example.test/old", "https://example.test/modal"]);
});

test("timeout zero disables pruning", async (t) => {
  const { closed } = setup(t, ["about:blank", "https://example.test/extra"], 0);
  t.mock.timers.tick(idleMs * 10);
  await flush();
  assert.deepEqual(closed, []);
});

test("a new request interrupts remaining closes", async (t) => {
  const { runtime, pages, context, closed } = setup(t, ["https://example.test/closing", "https://example.test/target", "https://example.test/keep"]);
  let finish!: () => void;
  pages[0].close = () => new Promise<void>((resolve) => {
    finish = () => { closed.push(pages[0].url()); resolve(); };
  });
  t.mock.timers.tick(idleMs);
  await flush();
  let started = false;
  runtime.batchOperation = async () => {
    started = true;
    assert.ok(context.pages().includes(pages[1]));
    runtime.touchPage(pages[1]);
  };
  const request = runtime.batch({ actions: [] });
  await flush();
  assert.equal(started, false);
  finish();
  await request;
  assert.equal(started, true);
  assert.deepEqual(closed, ["https://example.test/closing"]);
});

test("stalled idle close returns a bounded error without overlapping lifecycle operations", async (t) => {
  const { runtime, pages, closed } = setup(t, ["https://example.test/stalled", "https://example.test/keep"]);
  let finish!: () => void;
  pages[0].close = () => new Promise<void>((resolve) => {
    finish = () => { closed.push(pages[0].url()); resolve(); };
  });
  t.mock.timers.tick(idleMs);
  await flush();
  runtime.batchOperation = async () => assert.fail("must not overlap the pending close");
  const request = assert.rejects(runtime.batch({ actions: [] }), /Idle page close is still pending/);
  t.mock.timers.tick(5000);
  await flush();
  await request;
  finish();
  await flush();
  assert.deepEqual(closed, ["https://example.test/stalled"]);
});
