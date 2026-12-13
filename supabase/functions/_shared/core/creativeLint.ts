// Creative compliance + quality lint. Pure. Runs on every draft (manual, copy kit or AI-generated)
// and blocks publishing on errors. Site-specific rules come from sites.brand_profile.

export type Severity = "error" | "warning" | "info";

export interface LintIssue {
  severity: Severity;
  code: string;
  field: "headline" | "primary_text" | "description" | "destination_url" | "call_to_action" | "video_brief" | "image_url";
  message: string;
  suggestion?: string;
}

export interface CreativeInput {
  headline: string;
  primary_text: string;
  description?: string | null;
  call_to_action: string;
  destination_url: string;
  image_url?: string | null;
  video_brief?: string | null;
  /** Set only when a quote is from a real, documented customer. */
  real_testimonial_source?: string | null;
}

export interface BrandProfile {
  brand_name?: string;
  domain?: string;
  one_liner?: string;
  prices?: Array<{ label: string; amount: string }>;
  guarantee_days?: number;
  risky_claims?: Array<{ phrase: string; reason: string; safer: string }>;
  ai_example_names?: string[];
  ai_disclosure?: string;
  banned_phrases?: Array<{ phrase: string; reason: string }>;
  facts?: string[];
  ctas?: string[];
  headlines?: string[];
}

export const META_CTA_TYPES = [
  "LEARN_MORE", "SHOP_NOW", "SIGN_UP", "GET_OFFER", "ORDER_NOW", "BUY_NOW", "WATCH_MORE",
  "SUBSCRIBE", "DOWNLOAD", "CONTACT_US", "APPLY_NOW", "GET_QUOTE", "BOOK_NOW",
] as const;

const HEADLINE_HARD_LIMIT = 40;
const HEADLINE_MOBILE_TRUNCATE = 27;
const PRIMARY_TEXT_FOLD = 125;

// First-person experience claims read as testimonials when they appear in an ad.
const TESTIMONIAL_PATTERNS: Array<[RegExp, string]> = [
  [/\bbest\b[^.!?]{0,40}\b(i'?ve|i have|we'?ve|we have)\b[^.!?]{0,20}\b(had|given|bought|seen|ever)\b/i, "\"best ... I've ...\" claim"],
  [/\b(i|we)\s+(just\s+)?(made|turned|gave|bought|ordered|tried)\b/i, "first-person purchase/experience"],
  [/\b(my|our)\s+(mom|dad|parents|kids|wife|husband|family)\s+(cried|loved|lost it|was speechless)/i, "first-person reaction"],
  [/["“][^"”]{8,}["”]\s*[-–—]\s*[A-Z][a-z]+/, "attributed quote"],
  [/\b(customers|parents|families)\s+(say|love|rave)\b/i, "customer-sentiment claim"],
  [/\b\d(\.\d)?\s*(\/\s*5\s*)?stars?\b|★★★/i, "star rating"],
];

function lower(s: string | null | undefined): string {
  return (s ?? "").toLowerCase();
}

function allCopy(c: CreativeInput): Array<[LintIssue["field"], string]> {
  return [
    ["headline", c.headline ?? ""],
    ["primary_text", c.primary_text ?? ""],
    ["description", c.description ?? ""],
    ["video_brief", c.video_brief ?? ""],
  ];
}

export function lintCreative(c: CreativeInput, profile: BrandProfile = {}): LintIssue[] {
  const issues: LintIssue[] = [];

  // --- Structure ---------------------------------------------------------
  if (!c.headline?.trim()) issues.push({ severity: "error", code: "headline_missing", field: "headline", message: "Headline is required." });
  if (!c.primary_text?.trim()) issues.push({ severity: "error", code: "primary_text_missing", field: "primary_text", message: "Primary text is required." });
  const hl = [...(c.headline ?? "")].length;
  if (hl > HEADLINE_HARD_LIMIT) {
    issues.push({ severity: "error", code: "headline_too_long", field: "headline", message: `Headline is ${hl} characters; keep it under ${HEADLINE_HARD_LIMIT}.` });
  } else if (hl > HEADLINE_MOBILE_TRUNCATE) {
    issues.push({ severity: "info", code: "headline_may_truncate", field: "headline", message: `Headlines over ${HEADLINE_MOBILE_TRUNCATE} characters can truncate on some mobile placements.` });
  }
  const pt = [...(c.primary_text ?? "")].length;
  if (pt > PRIMARY_TEXT_FOLD) {
    issues.push({ severity: "info", code: "primary_text_fold", field: "primary_text", message: `Primary text is ${pt} characters; only ~${PRIMARY_TEXT_FOLD} show before "See more". Put the hook first.` });
  }
  if (!(META_CTA_TYPES as readonly string[]).includes(c.call_to_action)) {
    issues.push({ severity: "error", code: "cta_invalid", field: "call_to_action", message: `Unsupported call to action "${c.call_to_action}".` });
  }

  // --- Destination -------------------------------------------------------
  try {
    const u = new URL(c.destination_url);
    if (u.protocol !== "https:") issues.push({ severity: "error", code: "url_not_https", field: "destination_url", message: "Destination must use https." });
    if (profile.domain) {
      const host = u.hostname.replace(/^www\./, "");
      const want = profile.domain.replace(/^www\./, "");
      if (host !== want && !host.endsWith(`.${want}`)) {
        issues.push({ severity: "warning", code: "url_off_domain", field: "destination_url", message: `Destination is not on ${profile.domain}; first-party attribution needs the site tracker on the landing page.` });
      }
    }
    if (/utm_/i.test(u.search)) {
      issues.push({ severity: "info", code: "url_has_utms", field: "destination_url", message: "UTM tags are added automatically at publish (with ad IDs). Remove manual UTMs to avoid conflicts." });
    }
  } catch {
    issues.push({ severity: "error", code: "url_invalid", field: "destination_url", message: "Destination URL is not a valid URL." });
  }

  // --- Testimonials ------------------------------------------------------
  if (!c.real_testimonial_source) {
    for (const [field, text] of allCopy(c)) {
      for (const [re, label] of TESTIMONIAL_PATTERNS) {
        if (re.test(text)) {
          issues.push({
            severity: field === "video_brief" ? "warning" : "error",
            code: "testimonial_like",
            field,
            message: `Reads like a testimonial (${label}). Only use this if a real customer said it, and record the source.`,
            suggestion: "Rewrite in the brand's own voice, e.g. \"Make them the stars of their own Christmas movie.\"",
          });
          break;
        }
      }
    }
  }

  // --- Organic-only phrasing in paid ads ---------------------------------
  for (const [field, text] of allCopy(c)) {
    if (/link in bio/i.test(text)) {
      issues.push({ severity: "error", code: "link_in_bio", field, message: "\"Link in bio\" is organic-post phrasing; paid ads have a clickable link." });
    }
  }

  // --- Brand-profile rules -----------------------------------------------
  const text = allCopy(c).map(([, t]) => t).join("\n");
  if (profile.prices && profile.prices.length > 0) {
    const allowed = new Set(profile.prices.map((p) => p.amount.replace(/^\$/, "")));
    const found = text.match(/\$\s?\d+(?:[.,]\d{2})?/g) ?? [];
    for (const f of found) {
      const amt = f.replace(/[$\s]/g, "").replace(",", ".");
      const norm = amt.includes(".") ? amt : `${amt}.00`;
      if (!allowed.has(amt) && !allowed.has(norm)) {
        issues.push({
          severity: "error",
          code: "price_mismatch",
          field: "primary_text",
          message: `Price ${f} doesn't match current prices (${profile.prices.map((p) => `$${p.amount} ${p.label}`).join(", ")}).`,
        });
      }
    }
  }
  if (profile.guarantee_days) {
    const m = text.match(/(\d+)[-\s]day money[-\s]back/i);
    if (m && Number(m[1]) !== profile.guarantee_days) {
      issues.push({ severity: "error", code: "guarantee_mismatch", field: "primary_text", message: `Guarantee says ${m[1]} days; the policy is ${profile.guarantee_days} days.` });
    }
  }
  for (const rc of profile.risky_claims ?? []) {
    for (const [field, t] of allCopy(c)) {
      if (lower(t).includes(lower(rc.phrase))) {
        issues.push({ severity: "warning", code: "risky_claim", field, message: `"${rc.phrase}": ${rc.reason}`, suggestion: `Consider "${rc.safer}".` });
      }
    }
  }
  for (const name of profile.ai_example_names ?? []) {
    if (lower(text).includes(lower(name))) {
      const disclosed = /ai[-\s]generated/i.test(text) && /example/i.test(text);
      if (!disclosed) {
        issues.push({
          severity: "error",
          code: "ai_example_undisclosed",
          field: "primary_text",
          message: `${name} are AI-generated example people. Say it's an example made with AI-generated photos.`,
          suggestion: profile.ai_disclosure,
        });
      }
    }
  }
  for (const b of profile.banned_phrases ?? []) {
    for (const [field, t] of allCopy(c)) {
      if (lower(t).includes(lower(b.phrase))) {
        issues.push({ severity: "error", code: "banned_phrase", field, message: `"${b.phrase}": ${b.reason}` });
      }
    }
  }
  return issues;
}

export function hasBlockingIssues(issues: LintIssue[]): boolean {
  return issues.some((i) => i.severity === "error");
}
