import type { Config } from "@netlify/functions";
import { extractUserApiKey, ocrReceiptWithGemini } from "../shared/gemini_client.mts";

export default async (req: Request) => {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.image_base64 !== "string" || !body.image_base64.trim()) {
    return Response.json({ error: "image_base64 is required." }, { status: 400 });
  }

  const apiKey = extractUserApiKey(req, typeof body.api_key === "string" ? body.api_key : "");
  if (!apiKey) {
    return Response.json(
      {
        error: "Gemini API key required for Receipt Camera OCR. Add your free key in Settings.",
        code: "MISSING_API_KEY",
      },
      { status: 400 }
    );
  }

  const mimeType =
    typeof body.mime_type === "string" && body.mime_type.startsWith("image/")
      ? body.mime_type
      : "image/jpeg";

  try {
    const result = await ocrReceiptWithGemini(body.image_base64, mimeType, apiKey);
    return Response.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json(
      { error: `Receipt OCR failed: ${msg}` },
      { status: 502 }
    );
  }
};

export const config: Config = {
  path: "/api/ocr-receipt",
  method: "POST",
};
