import assert from "node:assert/strict";
import { once } from "node:events";
import { access, readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import { createApp } from "./server.js";

const token = "local-test-token-not-for-production";

test("requires credentials, preserves scalar values, and returns a PDF", async (t) => {
  let directory;
  const app = createApp({
    token,
    requestsPerMinute: 2,
    async compile(workdir, input, output) {
      directory = workdir;
      assert.equal(await readFile(input, "utf8"), "Hello, £0 / false / $&");
      await writeFile(output, "%PDF-1.7");
    },
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const endpoint = `http://127.0.0.1:${server.address().port}/api/compile`;
  const send = (authorization, body) => fetch(endpoint, {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal((await send("Bearer wrong", {})).status, 401);
  assert.equal((await send(`Bearer ${token}`, { template: 123 })).status, 400);
  const response = await send(`Bearer ${token}`, {
    template: "Hello, £{{price}} / {{flag}} / {{text}}",
    data: { price: 0, flag: false, text: "$&" },
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "%PDF-1.7");
  assert.equal((await send(`Bearer ${token}`, {})).status, 429);
  await assert.rejects(access(directory), { code: "ENOENT" });
});

test("returns 504 for a compiler timeout and removes its working directory", async (t) => {
  let directory;
  const app = createApp({
    token,
    async compile(workdir) {
      directory = workdir;
      throw Object.assign(new Error("timeout"), { killed: true });
    },
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/compile`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ template: "Hello", data: {} }),
  });
  assert.equal(response.status, 504);
  await response.text();
  await assert.rejects(access(directory), { code: "ENOENT" });
});
