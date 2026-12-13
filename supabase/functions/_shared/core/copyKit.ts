// Our Christmas Story (ourchristmasstory.org) marketing copy kit, as structured data.
// Source: "Our Christmas Story - Marketing Copy Kit". The kit's "Notes before you run these" are
// encoded as lint rules in OCS_BRAND_PROFILE so every draft is checked against them.
import type { BrandProfile } from "./creativeLint.ts";
import type { UnitEconomics } from "./economics.ts";
import type { TargetingPolicy } from "./targeting.ts";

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

/** Late-season angles added after reviewing competitor ads (patterns only, written in OCS's own
 *  words): a clear order-by date, "it's not a parcel", "instead of another boring gift", far-away
 *  family, and the people who say they want nothing. Every line sticks to the kit's facts. */
OCS_SEED_CREATIVES.push(
  {
    angle: "deadline",
    headline: "Order by Dec 24. Ready for Christmas.",
    primary_text:
      "Still time. Order by December 24 and your family's Christmas movie is ready for Christmas, usually within a day of approving the script. Preview your characters free first, no card needed. From $49.90, with a 14-day money-back guarantee. 🎄",
    description: "Free preview first",
    call_to_action: "LEARN_MORE",
    cta_label: "Start my free preview",
    destination_url: OCS_URL,
  },
  {
    angle: "no_shipping",
    headline: "Too late to ship? This doesn't ship.",
    primary_text:
      "Missed the shipping cutoffs? A Christmas movie starring your family arrives as a download and a private link to share, usually within a day of approving the script. See your characters free before you pay a thing.",
    description: "No parcel, no waiting on the post",
    call_to_action: "LEARN_MORE",
    cta_label: "See your characters free",
    destination_url: OCS_URL,
  },
  {
    angle: "instead_of",
    headline: "Not another candle this year",
    primary_text:
      "Candle, socks, gift card… or a narrated Christmas movie where they're the stars? We write it from your memories, traditions and inside jokes, and put your names in the end credits. Start free and see the characters first.",
    description: "One payment from $49.90",
    call_to_action: "LEARN_MORE",
    cta_label: "Start my free preview",
    destination_url: OCS_URL,
  },
  {
    angle: "far_apart",
    headline: "Apart this Christmas?",
    primary_text:
      "Can't all be together this year? Send a Christmas movie starring the whole family, with your letter read aloud on screen. It comes with a private link to share, so everyone can watch it wherever they are.",
    description: "Free preview, no card needed",
    call_to_action: "LEARN_MORE",
    cta_label: "Make our movie",
    destination_url: OCS_URL,
  },
  {
    angle: "want_nothing",
    headline: "For parents who \"don't want anything\"",
    primary_text:
      "They said not to get them anything. Give them something nobody else can: an animated Christmas movie about your family, written from your story, with a dedication from you in the credits. Free preview first.",
    description: "14-day money-back guarantee",
    call_to_action: "LEARN_MORE",
    cta_label: "Start my free preview",
    destination_url: OCS_URL,
  },
  {
    angle: "names",
    headline: "Your names in the end credits",
    primary_text:
      "Your family as animated characters, your traditions in the script, your names in the credits. Answer a few questions, add a photo or two, and preview your characters free. One payment, no subscription.",
    description: "From $49.90",
    call_to_action: "LEARN_MORE",
    cta_label: "See your characters free",
    destination_url: OCS_URL,
  },
);

/** Reels / short-video hooks from the kit. These are first-person; use them only with a real
 *  creator or customer saying them (lint flags them otherwise). */
export const OCS_VIDEO_HOOKS = [
  "I turned my family into a Christmas movie…",
  "POV: your parents open a movie about them on Christmas morning",
  "The most personal gift I've ever given took 10 minutes to make",
];

/** Sell only where the product is in the buyer's language and they can afford it: the six main
 *  English-speaking markets. Feeds only (no Audience Network), ages 30-65 to start. */
export const OCS_TARGETING_POLICY: TargetingPolicy = {
  allowed_countries: ["US", "GB", "CA", "AU", "NZ", "IE"],
  default_age_min: 30,
  default_age_max: 65,
  default_placements: "facebook_instagram_feeds",
  require_feeds_only: true,
};

/** Cost to make one order, per movie length (owner-supplied: $8 / $15 / $30).
 *  Card fees set a little above Stripe's US rate because most other countries pay
 *  international-card fees. Edit both in the app. */
export const OCS_UNIT_ECONOMICS: UnitEconomics = {
  tiers: [
    { price_cents: 4990, cost_cents: 800 },
    { price_cents: 5990, cost_cents: 1500 },
    { price_cents: 6990, cost_cents: 3000 },
  ],
  default_cost_cents: 3000,
  payment_fee_bps: 390,
  payment_fee_fixed_cents: 30,
};

/** Christmas flight. Break-even is about $36.87 per sale (the 3-minute movie leaves the least), so:
 *  aim for $25 a sale, pause any ad that spends $25 without a sale (learn cheaply), and pause ads
 *  whose cost per sale runs past break-even once they've spent $50. Editable in the app. */
export const OCS_SEASON = {
  season_end_date: "2026-12-25",
  // Midnight Christmas Eve on the US west coast, so orders stay open all of Dec 24 everywhere we sell.
  pause_at: "2026-12-25T08:00:00Z",
  suggested_target_cpa_cents: 2500,
  break_even_cpa_cents: 3687,
  no_sale_cutoff_cents: 2500,
  loser_check_min_spend_cents: 5000,
  // Profit first: an ad whose cost per sale passes $30 leaves under ~$7 a sale, so it's paused
  // rather than run to break-even.
  max_cpa_cents: 3000,
  suggested_daily_budget_cents: 5000,
  account_daily_cap_cents: 10000,
  boost: { cap_cents: 25000, from: "2026-12-18", to: "2026-12-23" },
};
