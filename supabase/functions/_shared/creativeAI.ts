// AI-drafted ad copy. Runs server-side only; the Anthropic key never reaches the apps.
// Output is always saved as DRAFTS and linted; nothing is published without approval.
import Anthropic from "npm:@anthropic-ai/sdk";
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

export async function generateCreatives(profile: BrandProfile, opts: { angle: string; count: number; notes?: string; destinationUrl: string }): Promise<Array<GeneratedCreative & { lint: ReturnType<typeof lintCreative> }>> {
  const apiKey = optionalEnv("ANTHROPIC_API_KEY");
  if (!apiKey) throw new HttpError(501, "ai_not_configured", "AI drafting is off. Set the ANTHROPIC_API_KEY server secret to enable it; the copy kit and manual drafts work without it.");
  const client = new Anthropic({ apiKey });
  const count = Math.min(Math.max(opts.count, 1), 6);
  const user = [
    `Write ${count} distinct ad variants for the angle: ${opts.angle}.`,
    opts.notes ? `Extra direction from the owner: ${opts.notes}` : "",
    `Destination: ${opts.destinationUrl}`,
  ].filter(Boolean).join("\n");

  // deno-lint-ignore no-explicit-any
  const params: any = {
    model: "claude-opus-5-5",
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    system: systemPrompt(profile),
    messages: [{ role: "user", content: user }],
  };
  let response;
  try {
    response = await client.beta.messages.create(params);
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) throw new HttpError(429, "ai_rate_limited", "The AI service is busy. Try again in a minute.");
    if (e instanceof Anthropic.AuthenticationError) throw new HttpError(502, "ai_auth", "The AI key was rejected. Check ANTHROPIC_API_KEY.");
    if (e instanceof Anthropic.APIError) throw new HttpError(502, "ai_error", `AI request failed (${e.status ?? "network"}).`);
    throw e;
  }
  if (response.stop_reason === "refusal") throw new HttpError(422, "ai_refused", "The AI declined this request. Try different direction notes.");
  // deno-lint-ignore no-explicit-any
  const text = (response.content as any[]).filter((b) => b.type === "text").map((b) => b.text).join("");
  let parsed: { variants?: GeneratedCreative[] };
  try {
    parsed = JSON.parse(text);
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
