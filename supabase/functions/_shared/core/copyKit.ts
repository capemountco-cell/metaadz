// Our Christmas Story (ourchristmasstory.org) marketing copy kit, as structured data.
// Source: "Our Christmas Story - Marketing Copy Kit". The kit's "Notes before you run these" are
// encoded as lint rules in OCS_BRAND_PROFILE so every draft is checked against them.
import type { BrandProfile } from "./creativeLint.ts";

export const OCS_DOMAIN = "ourchristmasstory.org";
export const OCS_URL = "https://ourchristmasstory.org/";

export const OCS_BRAND_PROFILE: BrandProfile = {
  brand_name: "Our Christmas Story",
  domain: OCS_DOMAIN,
  one_liner: "An animated Christmas movie starring the people you love, made from your story and a photo or two.",
  prices: [
    { label: "90-second movie", amount: "49.90" },
    { label: "2-minute movie", amount: "59.90" },
    { label: "3-minute movie", amount: "69.90" },
  ],
  guarantee_days: 14,
  risky_claims: [
    {
      phrase: "within 24 hours",
      reason: "Delivery depends on OpenAI and Replicate credit staying funded; orders wait if either runs out.",
      safer: "usually within a day",
    },
  ],
  ai_example_names: ["Matt & Jess", "Matt and Jess"],
  ai_disclosure: "Example made with AI-generated photos, not real customers.",
  banned_phrases: [
    { phrase: "Best gift idea I've had in years", reason: "Reads as a testimonial; not from a real customer." },
  ],
  facts: [
    "Turns your family into animated characters in a narrated Christmas movie all about you.",
    "You answer a few questions and add a photo or two.",
    "The script is written from your memories, traditions and inside jokes; you approve it (and can ask for changes) before anything is animated.",
    "Your animated characters and movie poster are free to preview, no card needed.",
    "Your names appear in the end credits, with a dedication from you.",
    "Downloads to keep plus a private link to share.",
    "One payment, no subscription: $49.90 (90 seconds), $59.90 (2 minutes), $69.90 (3 minutes).",
    "Arrives within 24 hours of approving the script (safer wording: usually within a day).",
    "14-day money-back guarantee.",
    "Optional extras: your letter read aloud on screen, an original song about your family over the end credits, a picture book, and a bedtime audio story for kids.",
    "Great gift for parents and grandparents.",
  ],
  ctas: ["Start my free preview", "Make our movie", "See your characters free"],
  headlines: [
    "Your family, as a Christmas movie",
    "The gift they'll watch every year",
    "Starring the people you love",
    "A Christmas movie about you",
    "See your characters free",
  ],
};

export const OCS_PRIMARY_TEXT = {
  emotional:
    "This year, give the gift of your own story. We turn your family into animated characters and make a narrated Christmas movie about your memories, traditions and inside jokes. Preview your characters free, approve the script, and it's yours within 24 hours. 🎄",
  direct:
    "Answer a few questions. Add a photo or two. Get an animated Christmas movie starring your family, written from your story and ready within 24 hours. Free preview, no card needed. One payment from $49.90, with a 14-day money-back guarantee.",
  gift_giver:
    "Stuck on what to get the people who have everything? Make them the stars of their own Christmas movie. It's narrated, animated and all about them, with your letter read aloud at the end. Start free and see the characters first.",
} as const;

export interface SeedCreative {
  angle: string;
  headline: string;
  primary_text: string;
  description: string;
  call_to_action: string;
  cta_label: string;
  destination_url: string;
  video_brief?: string;
}

/** Ready-to-review ad drafts built only from the kit's approved lines. Lint will flag the
 *  "within 24 hours" wording so you can decide whether to keep it or soften it. */
export const OCS_SEED_CREATIVES: SeedCreative[] = [
  {
    angle: "emotional",
    headline: "Your family, as a Christmas movie",
    primary_text: OCS_PRIMARY_TEXT.emotional,
    description: "Start my free preview",
    call_to_action: "LEARN_MORE",
    cta_label: "Start my free preview",
    destination_url: OCS_URL,
  },
  {
    angle: "direct",
    headline: "See your characters free",
    primary_text: OCS_PRIMARY_TEXT.direct,
    description: "Free preview, no card needed",
    call_to_action: "SIGN_UP",
    cta_label: "See your characters free",
    destination_url: OCS_URL,
  },
  {
    angle: "gift_giver",
    headline: "The gift they'll watch every year",
    primary_text: OCS_PRIMARY_TEXT.gift_giver,
    description: "Make our movie",
    call_to_action: "LEARN_MORE",
    cta_label: "Make our movie",
    destination_url: OCS_URL,
  },
  {
    angle: "emotional",
    headline: "Starring the people you love",
    primary_text: OCS_PRIMARY_TEXT.emotional.replace("within 24 hours", "usually within a day"),
    description: "Start my free preview",
    call_to_action: "LEARN_MORE",
    cta_label: "Start my free preview",
    destination_url: OCS_URL,
  },
  {
    angle: "direct",
    headline: "A Christmas movie about you",
    primary_text: OCS_PRIMARY_TEXT.direct.replace("ready within 24 hours", "usually ready within a day"),
    description: "One payment from $49.90",
    call_to_action: "LEARN_MORE",
    cta_label: "Make our movie",
    destination_url: OCS_URL,
  },
  {
    angle: "sample_video",
    headline: "A Christmas movie about you",
    primary_text:
      "Matt & Jess, ten Christmases in. This is what yours could look like. 🎬 Example made with AI-generated photos, not real customers.",
    description: "See your characters free",
    call_to_action: "WATCH_MORE",
    cta_label: "See your characters free",
    destination_url: OCS_URL,
    video_brief:
      "Use the Matt & Jess sample movie. Keep the on-screen label: \"Example made with AI-generated photos, not real customers.\"",
  },
];

/** Reels / short-video hooks from the kit. These are first-person; use them only with a real
 *  creator or customer saying them (lint flags them otherwise). */
export const OCS_VIDEO_HOOKS = [
  "I turned my family into a Christmas movie…",
  "POV: your parents open a movie about them on Christmas morning",
  "The most personal gift I've ever given took 10 minutes to make",
];

/** Default automation guidance for the Christmas flight. Editable in the app; not universal advice. */
export const OCS_SEASON = {
  season_end_date: "2026-12-25",
  suggested_target_cpa_cents: 2500, // ~2x ROAS on the $49.90 entry price; set your own before enabling automation
  suggested_daily_budget_cents: 3000,
};
