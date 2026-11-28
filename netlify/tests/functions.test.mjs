import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { build } from "esbuild";

const tmpOut = path.resolve(".tmp-test-build");

async function loadBundledFunction(entryRelPath) {
  const outfile = path.join(tmpOut, path.basename(entryRelPath).replace(/\.mts$/, ".mjs"));
  await build({
    entryPoints: [path.resolve(entryRelPath)],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["@netlify/functions", "@google/genai"],
  });
  const mod = await import(`file://${outfile.replace(/\\/g, "/")}`);
  return mod.default;
}

test.after(() => {
  fs.rmSync(tmpOut, { recursive: true, force: true });
});

test("sms-parse function extracts bank, amount, merchant, payment_mode, date", async () => {
  const handler = await loadBundledFunction("netlify/functions/sms-parse.mts");
  const req = new Request("https://example.com/api/sms/parse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sms_text: "Alert: Rs.450.00 debited from SBI Account ...4321 via UPI to SWIGGY Ref 12345",
      sender: "VM-SBIINB",
    }),
  });
  const res = await handler(req);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.amount, 450);
  assert.equal(data.merchant, "SWIGGY");
  assert.equal(data.bank, "SBI");
  assert.equal(data.payment_mode, "UPI");
  assert.equal(data.transaction_id, "12345");
  assert.equal(data.is_transactional, true);
});

test("sms-parse flags OTP messages with warning", async () => {
  const handler = await loadBundledFunction("netlify/functions/sms-parse.mts");
  const req = new Request("https://example.com/api/sms/parse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sms_text: "123456 is your OTP for transaction of Rs. 500 at AMAZON. Do not share.",
      sender: "AD-HDFCBK",
    }),
  });
  const res = await handler(req);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.is_transactional, false);
  assert.ok(data.warning);
});

test("categorize function splits items and falls back to local rules without API key", async () => {
  const handler = await loadBundledFunction("netlify/functions/categorize.mts");
  const req = new Request("https://example.com/api/categorize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      items_text: "cappuccino x2 Rs. 240\nParacetamol tablets\nMilk 60",
    }),
  });
  const res = await handler(req);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ai_mode, "local");
  assert.equal(data.items.length, 3);
  assert.equal(data.items[0].category, "Coffee");
  assert.equal(data.items[0].quantity, 2);
  assert.equal(data.items[0].estimated_price, 240);
  assert.equal(data.items[1].category, "Medical");
  assert.equal(data.items[2].category, "Groceries");
});

test("nlp-search function compiles natural language filters", async () => {
  const handler = await loadBundledFunction("netlify/functions/nlp-search.mts");
  const req = new Request("https://example.com/api/nlp-search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "Amazon above 500 in June" }),
  });
  const res = await handler(req);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.merchant, "AMAZON");
  assert.equal(data.min_amount, 500);
  assert.equal(data.month, 6);
});

test("insights function generates up to 4 budget observations", async () => {
  const handler = await loadBundledFunction("netlify/functions/insights.mts");
  const req = new Request("https://example.com/api/insights", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      currency: "₹",
      insights_data: [
        { category: "Groceries", limit: 8000, spent: 8500, last_month_spent: 5000 },
      ],
    }),
  });
  const res = await handler(req);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ai_mode, "local");
  assert.ok(Array.isArray(data.insights) && data.insights.length >= 2);
  assert.match(data.insights[0], /Groceries/);
});

test("ocr-receipt returns 400 when user has not set a Gemini API key", async () => {
  const handler = await loadBundledFunction("netlify/functions/ocr-receipt.mts");
  const req = new Request("https://example.com/api/ocr-receipt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image_base64: "AAAA", mime_type: "image/jpeg" }),
  });
  const res = await handler(req);
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.code, "MISSING_API_KEY");
});

test("verify-key bundles cleanly and rejects missing key", async () => {
  const handler = await loadBundledFunction("netlify/functions/verify-key.mts");
  const req = new Request("https://example.com/api/verify-key", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  const res = await handler(req);
  assert.equal(res.status, 400);
});
