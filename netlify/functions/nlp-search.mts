import type { Config } from "@netlify/functions";
import { extractUserApiKey, nlpSearchWithGemini } from "../shared/gemini_client.mts";

export default async (req: Request) => {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.query !== "string" || !body.query.trim()) {
    return Response.json({ error: "query is required." }, { status: 400 });
  }

  const currentYear =
    typeof body.current_year === "number" && Number.isInteger(body.current_year)
      ? body.current_year
      : new Date().getFullYear();

  const apiKey = extractUserApiKey(req, typeof body.api_key === "string" ? body.api_key : "");
  const filters = await nlpSearchWithGemini(body.query.trim(), currentYear, apiKey);
  return Response.json(filters);
};

export const config: Config = {
  path: "/api/nlp-search",
  method: "POST",
};
