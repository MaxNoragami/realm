// Run the worker on plain Node with in-memory D1/R2: `node test/serve.ts [port]` (token: dev). WEBHOOK_URL and WEBHOOK_TOKEN come from the environment.
import { createServer } from "node:http";
import { Readable } from "node:stream";
import worker from "../src/index.ts";
import { mockD1, mockR2 } from "./mock.ts";

const env = {
  DB: mockD1(),
  BUCKET: mockR2(),
  REALM_TOKEN: process.env.REALM_TOKEN || "dev",
  WEBHOOK_URL: process.env.WEBHOOK_URL,
  WEBHOOK_TOKEN: process.env.WEBHOOK_TOKEN,
} as never;
const exec = { waitUntil: (p: Promise<unknown>) => void p.catch(console.error) };
const port = Number(process.argv[2] || 8787);

createServer(async (req, res) => {
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const request = new Request(`http://localhost:${port}${req.url}`, {
    method: req.method,
    headers: req.headers as Record<string, string>,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream) : undefined,
    duplex: "half",
  } as RequestInit);
  const r = await worker.fetch(request, env, exec);
  res.writeHead(r.status, Object.fromEntries(r.headers));
  if (r.body) for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk);
  res.end();
}).listen(port, () => {
  const hook = process.env.WEBHOOK_URL ? `, webhook: ${process.env.WEBHOOK_URL}` : "";
  console.log(`realm dev server on http://localhost:${port} (token: dev${hook})`);
});
