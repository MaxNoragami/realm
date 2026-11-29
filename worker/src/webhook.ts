// Tells the service at WEBHOOK_URL about the items each request adds, in the background, so it never delays or fails the request.

import { publicItem, type Item, type RealmCtx } from "./common.ts";

/** POSTs one `items.created` event listing `items` without making the request wait; does nothing without WEBHOOK_URL. */
export function callWebhook(ctx: RealmCtx, items: Item[]) {
  const { WEBHOOK_URL: url, WEBHOOK_TOKEN: token } = ctx.env;
  if (!url) return;
  const event = {
    event: "items.created",
    realm: { id: ctx.realm.id, name: ctx.realm.name },
    items: items.map(publicItem),
  };
  ctx.exec.waitUntil(send(url, token, event).catch((e) => console.error("webhook failed:", e)));
}

async function send(url: string, token: string | undefined, event: object) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(event),
  });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`the webhook answered ${res.status}`);
}
