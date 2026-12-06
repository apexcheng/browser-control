// Explicit real-Chrome acceptance, isolated from the production profile/service.
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = await mkdtemp(path.join(os.tmpdir(), "browser-control-idle-"));
process.env.BROWSER_CONTROL_HOME = root;
process.env.BROWSER_CONTROL_PROFILE = path.join(root, "chrome-profile");
process.env.BROWSER_CONTROL_RUNTIME_DIR = path.join(root, "runtime");
process.env.BROWSER_CONTROL_ARTIFACT_DIR = path.join(root, "artifacts");
process.env.BROWSER_CONTROL_HEADLESS = "1";
const { BrowserRuntime } = await import("../src/runtime.js");
const runtime = new BrowserRuntime(1000);
let disabledRuntime: InstanceType<typeof BrowserRuntime> | undefined;
const server = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end('<!doctype html><title>Isolated idle test</title><textarea id="draft"></textarea>');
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
  const first = await runtime.pageCreate({ alias: "app", url });
  await runtime.pageAlias(first.id, "app", true);
  await evaluate("app", `(() => {
    localStorage.setItem("idle-test", "retained");
    document.cookie = "idle_test=retained; max-age=3600; path=/";
    document.querySelector("#draft").value = "unfinished form";
    return true;
  })()`);
  await delay(1500);
  assert.equal((await runtime.status()).running, true);
  assert.equal(await evaluate("app", 'document.querySelector("#draft").value'), "unfinished form");
  console.log("PASS: business page and unfinished form survive idle time");

  assert.equal((await runtime.status()).pages.length, 1);
  await runtime.pageCreate({ alias: "blank" });
  await evaluate("app", 'document.querySelector("#draft").value');
  await delay(1800);
  assert.ok((await runtime.status()).pages.some((page) => page.id === first.id));
  assert.ok((await stat(process.env.BROWSER_CONTROL_PROFILE)).isDirectory());
  assert.deepEqual(await evaluate("app", '({ stored: localStorage.getItem("idle-test"), cookie: document.cookie })'), {
    stored: "retained", cookie: "idle_test=retained",
  });
  console.log("PASS: idle tab pruning preserves Chrome and persistent site data");
  await runtime.shutdown();

  disabledRuntime = new BrowserRuntime(0);
  await disabledRuntime.pageCreate({});
  await delay(600);
  assert.equal((await disabledRuntime.status()).running, true);
  console.log("PASS: setting timeout to zero disables pruning");
} finally {
  if (disabledRuntime) await disabledRuntime.shutdown();
  await runtime.shutdown();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(root, { recursive: true, force: true });
}
