import type { Config } from "@netlify/functions";
import { categorizeWithGemini, extractUserApiKey } from "../shared/gemini_client.mts";

export default async (req: Request) => {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.items_text !== "string") {
    return Response.json({ error: "items_text is required." }, { status: 400 });
  }

  const apiKey = extractUserApiKey(req, typeof body.api_key === "string" ? body.api_key : "");
  const result = await categorizeWithGemini(body.items_text, apiKey);
  return Response.json(result);
};

export const config: Config = {
  path: "/api/categorize",
  method: "POST",
};
