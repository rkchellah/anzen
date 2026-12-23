/**
 * Tests for the chat reliability fixes, run against the real TypeScript modules
 * (run: node scripts/test-chat-reliability.mjs). Needs Node >= 22.18.
 */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) {
      const file = path.join(ROOT, `${specifier.slice(2)}.ts`);
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

// A production server whose Redis host is gone; every outbound call fails.
process.env.NODE_ENV = "production";
process.env.KV_REST_API_URL = "https://gone.invalid";
process.env.KV_REST_API_TOKEN = "test";
globalThis.fetch = async () => {
  throw new TypeError("fetch failed");
};
console.error = () => {};

const { checkChatRateLimit } = await import("@/lib/rate-limit");
const { rateLimitError } = await import("@/lib/api-response");
const { chatErrorMessage } = await import("@/lib/client-api");
const { isChatSaved } = await import("@/lib/chat-history");
const { HttpTimeoutError, withDeadline } = await import("@/lib/http");
const { extractEmailText } = await import("@/agent/gmail-body");

let failures = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}

await test("dead Redis is refused as an outage (503), not as rate limiting", async () => {
  const result = await checkChatRateLimit("user-1");
  assert.equal(result.allowed, false);
  assert.equal(result.reason, "unavailable");
  const response = rateLimitError(result);
  assert.equal(response.status, 503);
  assert.doesNotMatch((await response.json()).error, /too fast/);
});
await test("real rate limiting is still a 429", () => {
  assert.equal(rateLimitError({ reason: "limited", retryAfterSeconds: 9 }).status, 429);
});

await test("browser network errors get a readable message", () => {
  for (const text of ["Failed to fetch", "Load failed", "network error"]) {
    assert.match(chatErrorMessage(new TypeError(text), "x"), /Couldn't reach Anzen/);
  }
  assert.equal(chatErrorMessage(new Error('{"error":"Server says"}'), "x"), "Server says");
});

await test("a finished answer replaces a partial one with the same id", () => {
  const thread = (text) => [
    { id: "u", role: "user", parts: [{ type: "text", text: "hi" }] },
    { id: "a", role: "assistant", parts: [{ type: "text", text }] },
  ];
  const stored = { id: "c", title: "", updatedAt: 0, messages: thread("Half") };
  assert.equal(isChatSaved(stored, thread("Half and the rest")), false);
  assert.equal(isChatSaved(stored, thread("Half")), true);
  assert.equal(isChatSaved(undefined, thread("Half")), false);
});

await test("withDeadline passes results through and times out hung work", async () => {
  assert.equal(await withDeadline("x", 50, Promise.resolve(1)), 1);
  const keepAlive = setTimeout(() => {}, 1_000);
  await assert.rejects(withDeadline("x", 10, new Promise(() => {})), HttpTimeoutError);
  clearTimeout(keepAlive);
});

const part = (mimeType, text, filename = "") => ({
  mimeType,
  filename,
  body: { data: Buffer.from(text).toString("base64url") },
});
await test("email text prefers plain text and ignores attachments", () => {
  const payload = {
    mimeType: "multipart/mixed",
    parts: [
      part("text/plain", "attachment", "notes.txt"),
      { mimeType: "multipart/alternative", parts: [part("text/plain", "Héllo\r\n\r\nBob"), part("text/html", "<p>no</p>")] },
    ],
  };
  assert.deepEqual(extractEmailText(payload, 100), { text: "Héllo\nBob", truncated: false });
  assert.deepEqual(extractEmailText(payload, 3), { text: "Hél", truncated: true });
  assert.deepEqual(extractEmailText(undefined, 10), { text: "", truncated: false });
});
await test("HTML-only email is reduced to text", () => {
  const html = "<style>p{}</style><!-- x --><p>Tom &amp; Jo</p><script>bad()</script><b>Bye</b>";
  assert.equal(extractEmailText(part("text/html", html), 100).text, "Tom & Jo\nBye");
});
await test("hostile HTML is handled quickly", () => {
  const start = Date.now();
  for (const chunk of ["<", "<style", "<!--", "<br"]) {
    extractEmailText(part("text/html", chunk.repeat(200_000)), 100);
  }
  assert.ok(Date.now() - start < 2_000, `took ${Date.now() - start}ms`);
});

if (failures > 0) process.exit(1);
console.log("\nAll chat reliability tests passed");
