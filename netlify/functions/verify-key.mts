import type { Config } from "@netlify/functions";
import { extractUserApiKey, verifyGeminiKey } from "../shared/gemini_client.mts";

export default async (req: Request) => {
  const body = await req.json().catch(() => ({}));
  const apiKey = extractUserApiKey(req, typeof body?.api_key === "string" ? body.api_key : "");

  if (!apiKey) {
    return Response.json({ valid: false, error: "No API key provided." }, { status: 400 });
  }

  const status = await verifyGeminiKey(apiKey);
  return Response.json(status, { status: status.valid ? 200 : 400 });
};

export const config: Config = {
  path: "/api/verify-key",
  method: "POST",
};
