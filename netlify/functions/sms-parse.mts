import type { Config } from "@netlify/functions";
import { parseSms } from "../shared/sms_parser.mts";

export default async (req: Request) => {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.sms_text !== "string" || !body.sms_text.trim()) {
    return Response.json({ error: "sms_text is required." }, { status: 400 });
  }

  const parsed = parseSms(body.sms_text, typeof body.sender === "string" ? body.sender : "");
  return Response.json(parsed);
};

export const config: Config = {
  path: "/api/sms/parse",
  method: "POST",
};
