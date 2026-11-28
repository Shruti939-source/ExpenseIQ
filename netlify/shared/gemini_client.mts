import { GoogleGenAI } from "@google/genai";
import { CATEGORIES, normalizeCategory } from "./categories.mts";
import {
  type BudgetInsightInput,
  type CategorizationResult,
  type NlpSearchFilters,
  localCategorizeItems,
  localInsights,
  localNlpSearch,
} from "./local_ai.mts";

const GEMINI_MODELS = ["gemini-2.5-flash", "gemini-2.0-flash"];

function stripJsonFences(raw: string): string {
  let text = raw.trim();
  if (text.startsWith("```json")) text = text.slice(7);
  else if (text.startsWith("```")) text = text.slice(3);
  if (text.endsWith("```")) text = text.slice(0, -3);
  return text.trim();
}

export function extractUserApiKey(req: Request, bodyKey?: string): string {
  const fromHeader = req.headers.get("x-gemini-api-key")?.trim();
  if (fromHeader) return fromHeader;
  if (bodyKey?.trim()) return bodyKey.trim();
  return "";
}

async function generateJsonWithUserKey(
  apiKey: string,
  contents: Array<string | { inlineData: { data: string; mimeType: string } }>
): Promise<unknown> {
  const ai = new GoogleGenAI({ apiKey });
  let lastErr: unknown;

  for (const model of GEMINI_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          responseMimeType: "application/json",
        },
      });
      const text = response.text ?? "";
      return JSON.parse(stripJsonFences(text));
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

export async function categorizeWithGemini(
  itemsText: string,
  apiKey: string
): Promise<CategorizationResult> {
  if (!apiKey) {
    return localCategorizeItems(itemsText);
  }

  const prompt = `You are a personal finance assistant. Categorize each purchased item into one of these exact categories:
${CATEGORIES.join(", ")}.

For each item return:
- item_name: cleaned item name without prices or quantities
- category: one exact category from the list above
- subcategory: concise subcategory string
- estimated_price: number if specified in the item string, otherwise null
- quantity: integer (default 1)

Input items:
"""${itemsText}"""

Return strictly valid JSON:
{
  "category": "dominant official category",
  "items": [
    {
      "item_name": "Item Name",
      "category": "Official Category",
      "subcategory": "Subcategory",
      "estimated_price": 120,
      "quantity": 1
    }
  ]
}`;

  try {
    const parsed = (await generateJsonWithUserKey(apiKey, [prompt])) as {
      category?: string;
      items?: Array<{
        item_name?: string;
        category?: string;
        subcategory?: string;
        estimated_price?: number | null;
        quantity?: number;
      }>;
    };

    if (!parsed || !Array.isArray(parsed.items)) {
      return localCategorizeItems(itemsText);
    }

    const cleanItems = parsed.items.map((item) => ({
      item_name: String(item.item_name || "Item").trim(),
      category: normalizeCategory(item.category),
      subcategory: String(item.subcategory || "General").trim(),
      estimated_price:
        typeof item.estimated_price === "number" && Number.isFinite(item.estimated_price)
          ? item.estimated_price
          : null,
      quantity:
        typeof item.quantity === "number" && Number.isInteger(item.quantity) && item.quantity > 0
          ? item.quantity
          : 1,
    }));

    return {
      category: normalizeCategory(parsed.category || cleanItems[0]?.category),
      items: cleanItems,
      ai_mode: "gemini",
    };
  } catch {
    return localCategorizeItems(itemsText);
  }
}

export async function nlpSearchWithGemini(
  query: string,
  currentYear: number,
  apiKey: string
): Promise<NlpSearchFilters> {
  if (!apiKey) {
    return localNlpSearch(query, currentYear);
  }

  const prompt = `Convert this expense search query into structured JSON filters.
Official categories: ${CATEGORIES.join(", ")}.
Current year: ${currentYear}.
Allowed payment_mode values: UPI, Card, Cash, Wallet, Bank Transfer.

Query: "${query}"

Return JSON with only applicable optional keys:
{
  "category": "Official Category",
  "merchant": "UPPERCASE_MERCHANT",
  "min_amount": 500,
  "max_amount": 1000,
  "year": 2026,
  "month": 6,
  "item_name": "keyword",
  "payment_mode": "UPI"
}`;

  try {
    const parsed = (await generateJsonWithUserKey(apiKey, [prompt])) as Record<string, unknown>;
    const filters: NlpSearchFilters = { ai_mode: "gemini" };

    if (typeof parsed.category === "string" && parsed.category.trim()) {
      filters.category = normalizeCategory(parsed.category);
    }
    if (typeof parsed.merchant === "string" && parsed.merchant.trim()) {
      filters.merchant = parsed.merchant.trim().toUpperCase();
    }
    if (typeof parsed.min_amount === "number" && Number.isFinite(parsed.min_amount)) {
      filters.min_amount = parsed.min_amount;
    }
    if (typeof parsed.max_amount === "number" && Number.isFinite(parsed.max_amount)) {
      filters.max_amount = parsed.max_amount;
    }
    if (typeof parsed.year === "number" && Number.isInteger(parsed.year)) {
      filters.year = parsed.year;
    }
    if (
      typeof parsed.month === "number" &&
      Number.isInteger(parsed.month) &&
      parsed.month >= 1 &&
      parsed.month <= 12
    ) {
      filters.month = parsed.month;
    }
    if (typeof parsed.item_name === "string" && parsed.item_name.trim()) {
      filters.item_name = parsed.item_name.trim();
    }
    if (typeof parsed.payment_mode === "string" && parsed.payment_mode.trim()) {
      filters.payment_mode = parsed.payment_mode.trim();
    }

    return filters;
  } catch {
    return localNlpSearch(query, currentYear);
  }
}

export async function insightsWithGemini(
  insightsData: BudgetInsightInput[],
  currency: string,
  apiKey: string
): Promise<{ insights: string[]; ai_mode: "gemini" | "local" }> {
  if (!apiKey) {
    return { insights: localInsights(insightsData, currency), ai_mode: "local" };
  }

  const prompt = `You are a practical personal finance advisor. Given these monthly category spending stats (currency: ${currency}), return a JSON object with an "insights" array containing exactly 4 concise, actionable bullet strings highlighting budget utilization, month-over-month changes, and saving tips.

Stats:
${JSON.stringify(insightsData, null, 2)}

Return strictly:
{ "insights": ["...", "...", "...", "..."] }`;

  try {
    const parsed = (await generateJsonWithUserKey(apiKey, [prompt])) as { insights?: unknown };
    if (Array.isArray(parsed.insights) && parsed.insights.length > 0) {
      return {
        insights: parsed.insights.map((s) => String(s)).slice(0, 4),
        ai_mode: "gemini",
      };
    }
  } catch {
    // Fall back to local engine
  }

  return { insights: localInsights(insightsData, currency), ai_mode: "local" };
}

export interface ReceiptOcrResult {
  merchant: string;
  amount: number;
  date: string;
  payment_mode: string;
  items: Array<{
    item_name: string;
    category: string;
    subcategory: string;
    estimated_price: number | null;
    quantity: number;
  }>;
  ai_mode: "gemini";
}

export async function ocrReceiptWithGemini(
  imageBase64: string,
  mimeType: string,
  apiKey: string
): Promise<ReceiptOcrResult> {
  const today = new Date().toISOString().slice(0, 10);
  const prompt = `Extract the receipt details from this image.
Official categories: ${CATEGORIES.join(", ")}.
If the date is missing or unreadable, use "${today}".
Allowed payment_mode values: Card, UPI, Cash, Wallet, Bank Transfer.

Return strictly JSON:
{
  "merchant": "MERCHANT NAME",
  "amount": 0.00,
  "date": "YYYY-MM-DD",
  "payment_mode": "Card",
  "items": [
    {
      "item_name": "Item Name",
      "category": "Official Category",
      "subcategory": "Subcategory",
      "estimated_price": 100.00,
      "quantity": 1
    }
  ]
}`;

  const parsed = (await generateJsonWithUserKey(apiKey, [
    prompt,
    { inlineData: { data: imageBase64, mimeType } },
  ])) as {
    merchant?: string;
    amount?: number;
    date?: string;
    payment_mode?: string;
    items?: Array<{
      item_name?: string;
      category?: string;
      subcategory?: string;
      estimated_price?: number | null;
      quantity?: number;
    }>;
  };

  const items = Array.isArray(parsed.items)
    ? parsed.items.map((item) => ({
        item_name: String(item.item_name || "Receipt Item").trim(),
        category: normalizeCategory(item.category),
        subcategory: String(item.subcategory || "General").trim(),
        estimated_price:
          typeof item.estimated_price === "number" && Number.isFinite(item.estimated_price)
            ? item.estimated_price
            : null,
        quantity:
          typeof item.quantity === "number" && Number.isInteger(item.quantity) && item.quantity > 0
            ? item.quantity
            : 1,
      }))
    : [];

  const computedSum = items.reduce(
    (sum, item) => sum + (item.estimated_price ?? 0) * item.quantity,
    0
  );

  return {
    merchant: String(parsed.merchant || "RECEIPT MERCHANT").trim().toUpperCase(),
    amount:
      typeof parsed.amount === "number" && Number.isFinite(parsed.amount) && parsed.amount > 0
        ? parsed.amount
        : computedSum,
    date:
      typeof parsed.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date)
        ? parsed.date
        : today,
    payment_mode: String(parsed.payment_mode || "Card"),
    items,
    ai_mode: "gemini",
  };
}

export async function verifyGeminiKey(apiKey: string): Promise<{ valid: boolean; model?: string; error?: string }> {
  const ai = new GoogleGenAI({ apiKey });
  for (const model of GEMINI_MODELS) {
    try {
      await ai.models.generateContent({
        model,
        contents: "Reply with OK",
      });
      return { valid: true, model };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes("api key") || msg.includes("400") || msg.includes("403")) {
        return { valid: false, error: msg };
      }
    }
  }
  return { valid: false, error: "Could not reach Gemini with the provided key." };
}
