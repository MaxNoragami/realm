// The worker's webhook calls, as a local server receives them; `answer` lets a test make that server fail or stall.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setup, post, put } from "./setup.ts";

const PATH = "/webhook/rr/events";

async function webhook(t: TestContext, answer = (res: ServerResponse) => void res.end()) {
  const got: { method?: string; path?: string; authorization?: string; type?: string; body: unknown }[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { method, url: path, headers } = req;
    got.push({
      method,
      path,
      authorization: headers.authorization,
      type: headers["content-type"],
      body: JSON.parse(body),
    });
    answer(res);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${PATH}`;
  const close = () => {
    server.closeAllConnections();
    return new Promise<void>((ok) => server.close(() => ok()));
  };
  t.after(close);
  return { url, got, close };
}

const created = async (res: Promise<Response>) => {
  const r = await res;
  assert.equal(r.status, 201);
  const j = await r.json();
  return j.items ?? [j];
};

for (const link of [false, true]) {
  const via = link ? "through a link" : "as the owner";
  test(`each request that adds items ${via} calls the webhook once, with all it added`, async (t) => {
    const hook = await webhook(t);
    const { call, settled } = setup({ WEBHOOK_URL: hook.url, WEBHOOK_TOKEN: "x" });
    const trip = await (await post(call, "/api/realms", { name: "Trips" })).json();
    const drop = await (await post(call, `/api/realms/${trip.id}/links`, { scope: "drop", label: "bob" })).json();
    const base = link ? new URL(drop.url).pathname : `/api/realms/${trip.id}`;

    const twoFiles = new FormData();
    twoFiles.append("file", new Blob(["png"], { type: "image/png" }), "a.png");
    twoFiles.append("file", new Blob(["text"]), "b.txt");
    twoFiles.append("text", "two files");
    const requests: [string, number, () => Promise<Response>][] = [
      ["a form with two files", 2, () => call(`${base}/items`, { method: "POST", body: twoFiles })],
      ["a note", 1, () => call(`${base}/items`, { method: "POST", body: "buy oat milk" })],
      ["a file", 1, () => put(call, `${base}/files/list.txt?text=packing`, "tent, stove")],
      [
        "a multipart upload",
        1,
        async () => {
          const { upload } = await (await post(call, `${base}/uploads`, { name: "big.mkv" })).json();
          const part = await (await put(call, `${base}/uploads/${upload}/1`, "aaaa")).json();
          return post(call, `${base}/uploads/${upload}/complete`, { parts: [part] });
        },
      ],
    ];
    for (const [name, count, send] of requests) {
      const items = await created(send());
      await settled();
      assert.equal(items.length, count, name);
      assert.deepEqual(
        hook.got.splice(0),
        [
          {
            method: "POST",
            path: PATH,
            authorization: "Bearer x",
            type: "application/json",
            body: { event: "items.created", realm: { id: trip.id, name: "Trips" }, items },
          },
        ],
        name,
      );
    }
  });
}

test("without WEBHOOK_TOKEN, the webhook gets the event with no authorization", async (t) => {
  const hook = await webhook(t);
  const { call, settled } = setup({ WEBHOOK_URL: hook.url });
  const items = await created(call("/api/realms/main/items", { method: "POST", body: "buy oat milk" }));
  await settled();
  assert.deepEqual(
    hook.got.map(({ authorization, body }) => ({ authorization, body })),
    [{ authorization: undefined, body: { event: "items.created", realm: { id: "main", name: "Main" }, items } }],
  );
});

test("without WEBHOOK_URL, adding items sends no request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch");
  const { call, settled } = setup({ WEBHOOK_TOKEN: "x" });
  await created(call("/api/realms/main/items", { method: "POST", body: "buy oat milk" }));
  await created(put(call, "/api/realms/main/files/a.txt", "AAA"));
  await settled();
  assert.equal(fetch.mock.callCount(), 0);
});

test("a webhook that fails or can't be reached is logged, and the items are still added", async (t) => {
  const error = t.mock.method(console, "error", () => {});
  const failing = await webhook(t, (res) => void res.writeHead(500).end());
  const gone = await webhook(t);
  await gone.close();
  for (const url of [failing.url, gone.url, "not a url"]) {
    const { call, settled } = setup({ WEBHOOK_URL: url });
    const [note] = await created(call("/api/realms/main/items", { method: "POST", body: "buy oat milk" }));
    const [file] = await created(put(call, "/api/realms/main/files/a.txt", "AAA"));
    await settled();
    const listed = await (await call("/api/realms/main/items")).json();
    assert.deepEqual(listed.items.map((i: { id: string }) => i.id).sort(), [file.id, note.id].sort(), url);
  }
  assert.equal(failing.got.length, 2);
  assert.equal(error.mock.callCount(), 6);
});

test("an upload answers while the webhook is still busy", { timeout: 5000 }, async (t) => {
  const busy = Promise.withResolvers<void>();
  const hook = await webhook(t, (res) => void busy.promise.then(() => res.end()));
  const { call, settled } = setup({ WEBHOOK_URL: hook.url });
  await created(put(call, "/api/realms/main/files/a.txt", "AAA"));
  busy.resolve();
  await settled();
  assert.equal(hook.got.length, 1);
});
