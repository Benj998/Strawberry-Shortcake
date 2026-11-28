import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import http from "node:http";
import { resolveStaticPath, createStaticHandler, REPO_ROOT } from "../node/static.js";

test("URL layout", () => {
  assert.equal(resolveStaticPath("/"), join(REPO_ROOT, "client", "index.html"));
  assert.equal(resolveStaticPath("/spectate.html"), join(REPO_ROOT, "client", "spectate.html"));
  assert.equal(resolveStaticPath("/lib/x.js?v=1"), join(REPO_ROOT, "client", "lib", "x.js"));
  assert.equal(resolveStaticPath("/shared/config.js"), join(REPO_ROOT, "shared", "config.js"));
  assert.equal(resolveStaticPath("/fixtures/state.play.json"), join(REPO_ROOT, "fixtures", "state.play.json"));
});

test("browser-relative imports from client/ land on /shared/", () => {
  // client/main.js -> "../shared/config.js"; client/lib/a.js -> "../../shared/math.js"
  assert.equal(new URL("../shared/config.js", "http://h/main.js").pathname, "/shared/config.js");
  assert.equal(new URL("../../shared/math.js", "http://h/lib/a.js").pathname, "/shared/math.js");
});

test("no escapes and no Node-only code", () => {
  assert.equal(resolveStaticPath("/../package.json"), null);
  assert.equal(resolveStaticPath("/%2e%2e/%2e%2e/etc/passwd"), null);
  assert.equal(resolveStaticPath("/shared/node/static.js"), null);
  assert.equal(resolveStaticPath("/%E0%A4%A"), null);
});

test("handler serves shared files with a JS content type", async () => {
  const serve = createStaticHandler();
  const server = http.createServer(async (req, res) => {
    if (!(await serve(req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const ok = await fetch(`${base}/shared/config.js`);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("content-type"), /javascript/);
    assert.match(await ok.text(), /export const CONFIG/);
    assert.equal((await fetch(`${base}/shared/nope.js`)).status, 404);
    assert.equal((await fetch(`${base}/shared/node/static.js`)).status, 403);
  } finally {
    server.close();
  }
});
