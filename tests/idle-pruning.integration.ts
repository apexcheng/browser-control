// Real Chrome on a temporary profile; never uses the installed service.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = await mkdtemp(path.join(os.tmpdir(), "browser-control-prune-"));
process.env.BROWSER_CONTROL_HOME = root;
process.env.BROWSER_CONTROL_PROFILE = path.join(root, "chrome-profile");
process.env.BROWSER_CONTROL_RUNTIME_DIR = path.join(root, "runtime");
process.env.BROWSER_CONTROL_ARTIFACT_DIR = path.join(root, "artifacts");
process.env.BROWSER_CONTROL_HEADLESS = process.env.BROWSER_CONTROL_TEST_HEADLESS ?? "1";
const { BrowserRuntime } = await import("../src/runtime.js");
const idleMs = 2000;
const runtime = new BrowserRuntime(idleMs);
const server = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end('<!doctype html><title>Isolated tab cleanup</title><textarea id="draft"></textarea>');
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert.ok(address && typeof address !== "string");
const url = `http://127.0.0.1:${address.port}/`;

async function evaluate(page: string, expression: string) {
  const result = await runtime.batch({ page, actions: [{ op: "evaluate", expression }] });
  assert.equal(result.ok, true);
  return (result.results as Array<{ value: unknown }>)[0].value;
}

try {
  await delay(2 * idleMs);
  assert.equal((await runtime.status()).launch_count, 0);
  const retained = await runtime.pageCreate({ alias: "keep", url });
  await runtime.pageAlias(retained.id, "keep", true);
  const extra = await runtime.pageCreate({ alias: "extra", url });
  await runtime.pageAlias(extra.id, "extra", true);
  await runtime.pageCreate({ alias: "blank" });
  await evaluate(retained.id, `(() => {
    sessionStorage.setItem("idle-test", "retained");
    document.cookie = "idle_test=retained; max-age=3600; path=/";
    document.querySelector("#draft").value = "unfinished form";
    return true;
  })()`);
  await runtime.pageAlias(extra.id, "extra", false);
  const batch = evaluate(extra.id, `new Promise(resolve => setTimeout(() => resolve("finished"), 3500))`);
  await delay(2600);
  assert.ok((await runtime.status()).pages.some(({ id }) => id === extra.id), "active batch's tab was closed");
  assert.equal(await batch, "finished");
  assert.ok((await runtime.status()).pages.some(({ id }) => id === extra.id));

  const deadline = Date.now() + 5_000;
  let status = await runtime.status();
  while (status.pages.length > 1) {
    assert.ok(Date.now() < deadline, "idle Chrome did not prune to one page within 5 seconds");
    await delay(60);
    status = await runtime.status();
  }
  assert.equal(status.running, true);
  assert.equal(status.launch_count, 1);
  assert.deepEqual(status.pages.map(({ id }) => id), [retained.id]);
  assert.deepEqual(await evaluate("keep", `({
    stored: sessionStorage.getItem("idle-test"),
    cookie: document.cookie,
    draft: document.querySelector("#draft").value
  })`), { stored: "retained", cookie: "idle_test=retained", draft: "unfinished form" });
  console.log("PASS: active batch survives; idle cleanup retains the original page, alias, draft and one Chrome launch");

  await runtime.pageAlias(retained.id, "keep", false);
  await runtime.pageClose(retained.id);
  await delay(2 * idleMs);
  status = await runtime.status();
  assert.equal(status.running, true);
  assert.equal(status.launch_count, 1);
  assert.deepEqual(status.pages, []);
  console.log("PASS: an already empty context is not closed or relaunched by idle cleanup");
} finally {
  await runtime.shutdown();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(root, { recursive: true, force: true });
}
