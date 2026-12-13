// AI-drafted ad copy via OpenAI. Runs server-side only; OPENAI_API_KEY never reaches the apps.
// Output is always saved as DRAFTS and linted; nothing is published without approval.
import { type BrandProfile, lintCreative, META_CTA_TYPES } from "./core/creativeLint.ts";
import { optionalEnv } from "./env.ts";
import { HttpError } from "./http.ts";

export interface GeneratedCreative {
  angle: string;
  headline: string;
  primary_text: string;
  description: string;
  call_to_action: string;
  cta_label: string;
  video_brief: string;
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["variants"],
  properties: {
    variants: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["angle", "headline", "primary_text", "description", "call_to_action", "cta_label", "video_brief"],
        properties: {
          angle: { type: "string" },
          headline: { type: "string" },
          primary_text: { type: "string" },
          description: { type: "string" },
          call_to_action: { type: "string", enum: [...META_CTA_TYPES] },
          cta_label: { type: "string" },
          video_brief: { type: "string" },
        },
      },
    },
  },
};

function systemPrompt(profile: BrandProfile): string {
  return [
    `You write Meta (Facebook/Instagram) ad copy for ${profile.brand_name ?? "a small business"} (${profile.domain ?? ""}).`,
    "Use only the product facts provided. Do not invent features, prices, discounts, deadlines, statistics, awards or reviews.",
    "Never write testimonials or anything that reads like one: no first-person customer voice (\"I made...\", \"my parents cried\"), no quotes, no star ratings.",
    "Write in the brand's own voice, warm and plain. Headlines must be under 40 characters (aim for 27 or fewer). Put the hook in the first 125 characters of the primary text.",
    "Prefer \"usually within a day\" over hard delivery promises.",
    "State prices, the money-back guarantee and delivery timing only exactly as the product facts give them.",
    "You may get a market signal about an angle. It is numbers only: never imitate, paraphrase or mention competitors or their ads; write original copy.",
    profile.ai_example_names?.length
      ? `If you mention the sample movie (${profile.ai_example_names.join(", ")}), say it's an example made with AI-generated photos.`
      : "",
    "The video_brief is a short direction for a 9:16 video (first 2 seconds hook, shots, on-screen text). It is a brief for a human editor, not a script claiming to be a customer.",
    "",
    "Product facts:",
    ...(profile.facts ?? []).map((f) => `- ${f}`),
    profile.one_liner ? `One-liner: ${profile.one_liner}` : "",
    profile.headlines?.length ? `Approved headlines (style reference): ${profile.headlines.join(" | ")}` : "",
    profile.ctas?.length ? `Approved CTA phrases: ${profile.ctas.join(" | ")}` : "",
  ].filter(Boolean).join("\n");
}

const DEFAULT_MODEL = "gpt-5";

export async function generateCreatives(
  profile: BrandProfile,
  opts: { angle: string; count: number; notes?: string; destinationUrl: string; marketBrief?: string },
): Promise<Array<GeneratedCreative & { lint: ReturnType<typeof lintCreative> }>> {
  const apiKey = optionalEnv("OPENAI_API_KEY");
  if (!apiKey) throw new HttpError(501, "ai_not_configured", "AI drafting is off. Set the OPENAI_API_KEY server secret to enable it; the copy kit and manual drafts work without it.");
  const count = Math.min(Math.max(opts.count, 1), 6);
  const user = [
    `Write ${count} distinct ad variants for the angle: ${opts.angle}.`,
    opts.notes ? `Extra direction from the owner: ${opts.notes}` : "",
    opts.marketBrief ? opts.marketBrief : "",
    `Destination: ${opts.destinationUrl}`,
  ].filter(Boolean).join("\n");

  let res: Response;
  try {
    res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: optionalEnv("METAADZ_OPENAI_MODEL") ?? DEFAULT_MODEL,
        messages: [
          { role: "system", content: systemPrompt(profile) },
          { role: "user", content: user },
        ],
        response_format: { type: "json_schema", json_schema: { name: "ad_variants", strict: true, schema: SCHEMA } },
      }),
    });
  } catch {
    throw new HttpError(502, "ai_error", "AI request failed (network).");
  }
  // deno-lint-ignore no-explicit-any
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 429) throw new HttpError(429, "ai_rate_limited", "The AI service is busy. Try again in a minute.");
    if (res.status === 401 || res.status === 403) throw new HttpError(502, "ai_auth", "The AI key was rejected. Check OPENAI_API_KEY.");
    throw new HttpError(502, "ai_error", `AI request failed (${res.status}).`);
  }
  const message = data?.choices?.[0]?.message;
  if (message?.refusal) throw new HttpError(422, "ai_refused", "The AI declined this request. Try different direction notes.");
  let parsed: { variants?: GeneratedCreative[] };
  try {
    parsed = JSON.parse(message?.content ?? "");
  } catch {
    throw new HttpError(502, "ai_bad_output", "The AI returned an unexpected format. Try again.");
  }
  const variants = Array.isArray(parsed.variants) ? parsed.variants.slice(0, count) : [];
  return variants
    .filter((v) => typeof v?.headline === "string" && typeof v?.primary_text === "string")
    .map((v) => {
      const c = { ...v, destination_url: opts.destinationUrl };
      return { ...v, lint: lintCreative(c, profile) };
    });
}
