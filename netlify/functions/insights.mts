import type { Config } from "@netlify/functions";
import { extractUserApiKey, insightsWithGemini } from "../shared/gemini_client.mts";
import type { BudgetInsightInput } from "../shared/local_ai.mts";

export default async (req: Request) => {
  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.insights_data)) {
    return Response.json({ error: "insights_data array is required." }, { status: 400 });
  }

  const currency = typeof body.currency === "string" && body.currency ? body.currency : "₹";
  const apiKey = extractUserApiKey(req, typeof body.api_key === "string" ? body.api_key : "");
  const data = body.insights_data as BudgetInsightInput[];

  const result = await insightsWithGemini(data, currency, apiKey);
  return Response.json(result);
};

export const config: Config = {
  path: "/api/insights",
  method: "POST",
};
