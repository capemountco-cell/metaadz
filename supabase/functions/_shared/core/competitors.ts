// Competitor tracker (pure logic). Data comes from the official Meta Ad Library API (/ads_archive).
// We classify each competitor ad into one of OUR angles and only ever surface patterns: how many ads
// use an angle and how long they keep running. Competitor wording never leaves this module's inputs:
// the scoreboard, long-runner list and AI brief carry metadata and numbers only.

export const COMPETITOR_ANGLES = [
  "deadline",
  "no_shipping",
  "instead_of",
  "far_apart",
  "want_nothing",
  "names",
  "kids_star",
  "memories",
  "price_offer",
  "other",
] as const;
export type CompetitorAngle = typeof COMPETITOR_ANGLES[number];

export function isCompetitorAngle(v: unknown): v is CompetitorAngle {
  return typeof v === "string" && (COMPETITOR_ANGLES as readonly string[]).includes(v);
}

/** Ad Library fields we request. Ad Library only returns non-political ads delivered in the EU / UK. */
export const AD_ARCHIVE_FIELDS = [
  "id",
  "page_id",
  "page_name",
  "ad_delivery_start_time",
  "ad_delivery_stop_time",
  "ad_creative_bodies",
  "ad_creative_link_titles",
  "ad_creative_link_captions",
  "ad_creative_link_descriptions",
  "ad_snapshot_url",
  "languages",
  "publisher_platforms",
  "eu_total_reach",
  "target_ages",
  "target_gender",
  "target_locations",
  "age_country_gender_reach_breakdown",
].join(",");

export const DEFAULT_COMPETITOR_COUNTRIES = ["DE", "AT", "CH", "NL", "FR", "IE", "BE", "LU", "DK", "SE", "IT", "ES", "PL"];

export interface CompetitorAdRow {
  library_id: string;
  page_id: string | null;
  page_name: string | null;
  bodies: string[];
  link_titles: string[];
  link_captions: string[];
  link_descriptions: string[];
  snapshot_url: string | null;
  languages: string[];
  platforms: string[];
  started_on: string | null;
  stopped_on: string | null;
  eu_total_reach: number | null;
  target_ages: string | null;
  target_gender: string | null;
  target_locations: unknown[] | null;
  age_country_gender_reach: unknown[] | null;
}

// ---- parsing -------------------------------------------------------------------------------

function str(v: unknown): string | null {
  if (typeof v === "string") return v.trim() === "" ? null : v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function strList(v: unknown, max = 50): string[] {
  if (!Array.isArray(v)) return typeof v === "string" && v.trim() ? [v.trim()] : [];
  return v.map(str).filter((s): s is string => s !== null).slice(0, max);
}

const DAY = /^(\d{4}-\d{2}-\d{2})/;
function dateOnly(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const m = DAY.exec(s);
  if (m && !Number.isNaN(Date.parse(`${m[1]}T00:00:00Z`))) return m[1];
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

function intOrNull(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/** Normalizes one /ads_archive row. Returns null when the row has no Ad Library id. */
export function parseAdArchiveRow(raw: unknown): CompetitorAdRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  if (!id) return null;
  const ages = r.target_ages;
  const targetAges = Array.isArray(ages) ? (strList(ages).join("-") || null) : str(ages);
  return {
    library_id: id,
    page_id: str(r.page_id),
    page_name: str(r.page_name),
    bodies: strList(r.ad_creative_bodies),
    link_titles: strList(r.ad_creative_link_titles),
    link_captions: strList(r.ad_creative_link_captions),
    link_descriptions: strList(r.ad_creative_link_descriptions),
    snapshot_url: str(r.ad_snapshot_url),
    languages: strList(r.languages),
    platforms: strList(r.publisher_platforms),
    started_on: dateOnly(r.ad_delivery_start_time),
    stopped_on: dateOnly(r.ad_delivery_stop_time),
    eu_total_reach: intOrNull(r.eu_total_reach),
    target_ages: targetAges,
    target_gender: str(r.target_gender),
    target_locations: Array.isArray(r.target_locations) ? r.target_locations : null,
    age_country_gender_reach: Array.isArray(r.age_country_gender_reach_breakdown) ? r.age_country_gender_reach_breakdown : null,
  };
}

// ---- angle classification ------------------------------------------------------------------

// Keyword stems per angle, English + German. "*" = prefix match (German compounds / plurals),
// otherwise the keyword must stand alone. Phrases score 2, single words 1; highest score wins and
// ties go to the earlier angle in COMPETITOR_ANGLES.
const KEYWORDS: Record<Exclude<CompetitorAngle, "other">, string[]> = {
  deadline: [
    "order by", "order today", "order now", "last chance", "still time", "in time for christmas", "before christmas",
    "arrives in time", "last minute", "last-minute", "deadline", "countdown", "hurry", "don't miss", "only days left",
    "rechtzeitig*", "bis heiligabend", "vor weihnachten", "bis weihnachten", "zu weihnachten da", "letzte chance",
    "bestellschluss", "nur noch", "noch schnell", "jetzt noch", "last-minute-geschenk*",
  ],
  no_shipping: [
    "no shipping", "no delivery", "shipping cutoff*", "missed the shipping", "instant download", "digital gift",
    "download", "no waiting", "delivered by email", "arrives by email", "no parcel",
    "lieferung*", "kein versand", "ohne versand", "keine versandkosten", "kein paket", "sofort*", "digital*",
    "per e-mail", "per email", "zum download",
  ],
  instead_of: [
    "instead of", "another boring", "boring gift*", "same old", "tired of", "socks", "gift card*", "candle*",
    "something different", "not another", "the usual gift*",
    "statt", "anstatt", "anstelle", "schon wieder", "langweilig*", "socken", "gutschein", "einfallslos*",
    "mal etwas anderes", "nicht schon wieder",
  ],
  far_apart: [
    "far away", "far apart", "miles apart", "miles away", "can't be together", "cannot be together", "long distance",
    "long-distance", "abroad", "apart this year", "wherever they are", "miss you", "across the world",
    "weit weg", "weit entfernt", "entfernung*", "getrennt", "nicht zusammen", "im ausland", "in der ferne",
    "vermiss*", "über die feiertage nicht",
  ],
  want_nothing: [
    "want nothing", "wants nothing", "has everything", "have everything", "hard to buy for", "for your parents",
    "for parents", "for mom", "for dad", "grandparents", "grandma", "grandpa", "granny", "mom and dad", "mum and dad",
    "wünscht sich nichts", "wünschen sich nichts", "will nichts", "wollen nichts", "hat schon alles",
    "haben schon alles", "für eltern", "für die eltern", "für deine eltern", "eltern", "oma*", "opa*", "großeltern", "grosseltern", "mama", "papa",
  ],
  names: [
    "personalize*", "personalise*", "your name", "their name*", "names", "credits",
    "end credits", "custom", "customized", "made for you", "one of a kind",
    "personalisiert*", "personalisierbar*", "namen*", "abspann", "individuell*", "mit eurem namen", "mit ihrem namen",
    "einzigartig*",
  ],
  kids_star: [
    "kids", "kid", "children", "child", "little ones", "your child", "star of", "the star", "starring", "hero",
    "heroes", "main character",
    "kinder*", "kind", "ihr kind", "dein kind", "hauptrolle", "hauptfigur", "held", "heldin", "helden*", "star",
    "kleine*",
  ],
  memories: [
    "memories", "memory", "photos", "photo", "pictures", "picture", "moments", "remember", "keepsake",
    "erinnerung*", "fotos", "foto", "bilder", "bild", "momente", "andenken", "familienfoto*",
  ],
  price_offer: [
    "discount", "sale", "deal", "deals", "save", "coupon", "promo code", "use code", "black friday", "cyber monday",
    "half price", "free shipping", "% off",
    "rabatt*", "angebot*", "spar*", "reduziert", "gutscheincode", "aktion*", "nur heute",
    "versandkostenfrei",
  ],
};

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MATCHERS: Array<{ angle: CompetitorAngle; re: RegExp; weight: number }> = [];
for (const angle of COMPETITOR_ANGLES) {
  if (angle === "other") continue;
  for (const k of KEYWORDS[angle]) {
    const prefix = k.endsWith("*");
    const word = prefix ? k.slice(0, -1) : k;
    const startsWithLetter = /^[\p{L}\p{N}]/u.test(word);
    const endsWithLetter = /[\p{L}\p{N}]$/u.test(word);
    const left = startsWithLetter ? "(?<![\\p{L}\\p{N}])" : "";
    const right = prefix || !endsWithLetter ? "" : "(?![\\p{L}\\p{N}])";
    MATCHERS.push({ angle, re: new RegExp(left + escapeRe(word) + right, "giu"), weight: word.includes(" ") ? 2 : 1 });
  }
}
const PERCENT = /\d{1,2}\s?%/g;

/** Keyword-based angle for a competitor ad (bodies + link titles/descriptions), English and German. */
export function classifyAngle(texts: string[]): CompetitorAngle {
  const text = texts.filter((t) => typeof t === "string").join("\n").toLowerCase().replace(/[’`]/g, "'");
  if (!text.trim()) return "other";
  const scores = new Map<CompetitorAngle, number>();
  for (const m of MATCHERS) {
    m.re.lastIndex = 0;
    const hits = text.match(m.re)?.length ?? 0;
    if (hits) scores.set(m.angle, (scores.get(m.angle) ?? 0) + hits * m.weight);
  }
  const pct = text.match(PERCENT)?.length ?? 0;
  if (pct) scores.set("price_offer", (scores.get("price_offer") ?? 0) + pct * 2);
  let best: CompetitorAngle = "other";
  let bestScore = 0;
  for (const angle of COMPETITOR_ANGLES) {
    const s = scores.get(angle) ?? 0;
    if (s > bestScore) {
      best = angle;
      bestScore = s;
    }
  }
  return best;
}

// ---- longevity -----------------------------------------------------------------------------

const MS_DAY = 86_400_000;
function dayMs(d: string): number | null {
  const m = DAY.exec(d);
  if (!m) return null;
  const ms = Date.parse(`${m[1]}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

/** Calendar days an ad has run, counting both the start and the last day (started today = 1).
 *  Ads still running count up to `today`. null when the start date is unknown. */
export function daysRunning(startedOn: string | null | undefined, stoppedOn: string | null | undefined, today: string): number | null {
  if (!startedOn) return null;
  const start = dayMs(startedOn);
  const now = dayMs(today);
  if (start === null || now === null) return null;
  const stop = stoppedOn ? dayMs(stoppedOn) : null;
  const end = stop === null ? now : Math.min(stop, now);
  if (end < start) return 0;
  return Math.round((end - start) / MS_DAY) + 1;
}

export const SURVIVOR_DAYS = 14;

/** Minimal ad shape the scoreboard needs. Extra fields (e.g. bodies) are ignored, never copied. */
export interface ScoreInput {
  library_id: string;
  angle: string;
  started_on: string | null;
  stopped_on: string | null;
  snapshot_url: string | null;
  page_name: string | null;
}

export interface ScoreboardRow {
  angle: CompetitorAngle;
  ads: number;
  active: number;
  median_days: number | null;
  max_days: number | null;
  survivors: number;
  /** Share (0-1) of ads with a known start date that ran >= SURVIVOR_DAYS days. */
  survivor_share: number;
}

export interface LongRunner {
  library_id: string;
  angle: CompetitorAngle;
  days: number;
  active: boolean;
  snapshot_url: string | null;
  page_name: string | null;
}

export interface Scoreboard {
  today: string;
  total_ads: number;
  survivor_days: number;
  rows: ScoreboardRow[];
  long_runners: LongRunner[];
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function isActive(a: ScoreInput, today: string): boolean {
  return !a.stopped_on || a.stopped_on >= today;
}

/** Per-angle counts and longevity. Long-runners carry metadata + the Ad Library snapshot link only. */
export function scoreboard(ads: ScoreInput[], today: string, longRunnerLimit = 20): Scoreboard {
  const by = new Map<CompetitorAngle, { ads: number; active: number; days: number[] }>();
  const runners: LongRunner[] = [];
  for (const a of ads) {
    const angle: CompetitorAngle = isCompetitorAngle(a.angle) ? a.angle : "other";
    const g = by.get(angle) ?? { ads: 0, active: 0, days: [] };
    g.ads += 1;
    const active = isActive(a, today);
    if (active) g.active += 1;
    const d = daysRunning(a.started_on, a.stopped_on, today);
    if (d !== null) {
      g.days.push(d);
      runners.push({ library_id: a.library_id, angle, days: d, active, snapshot_url: a.snapshot_url ?? null, page_name: a.page_name ?? null });
    }
    by.set(angle, g);
  }
  const rows: ScoreboardRow[] = [...by.entries()].map(([angle, g]) => {
    const survivors = g.days.filter((d) => d >= SURVIVOR_DAYS).length;
    return {
      angle,
      ads: g.ads,
      active: g.active,
      median_days: median(g.days),
      max_days: g.days.length ? Math.max(...g.days) : null,
      survivors,
      survivor_share: g.days.length ? survivors / g.days.length : 0,
    };
  });
  rows.sort((a, b) => b.survivors - a.survivors || b.ads - a.ads || COMPETITOR_ANGLES.indexOf(a.angle) - COMPETITOR_ANGLES.indexOf(b.angle));
  runners.sort((a, b) => b.days - a.days || Number(b.active) - Number(a.active) || a.library_id.localeCompare(b.library_id));
  return { today, total_ads: ads.length, survivor_days: SURVIVOR_DAYS, rows, long_runners: runners.slice(0, Math.max(0, longRunnerLimit)) };
}

// ---- AI brief ------------------------------------------------------------------------------

/** Our own one-line description of each angle (never competitor wording). */
export const ANGLE_THEMES: Record<CompetitorAngle, string> = {
  deadline: "a clear order-by date so it's ready in time for Christmas",
  no_shipping: "nothing to ship: it arrives digitally, so shipping cutoffs don't matter",
  instead_of: "a meaningful alternative to the usual generic gifts",
  far_apart: "family who can't be together this Christmas",
  want_nothing: "the parents or grandparents who say they want nothing",
  names: "personalized: their names and a dedication in the end credits",
  kids_star: "the children as the stars of the story",
  memories: "built from the family's own memories and a photo or two",
  price_offer: "price and value (use only the real prices; do not invent discounts)",
  other: "a general family Christmas gift",
};

/** Short brief for the AI drafter: the angle and the numbers, nothing else. */
export function angleBrief(row: ScoreboardRow): string {
  const pct = Math.round(row.survivor_share * 100);
  const med = row.median_days === null ? "unknown" : `${Math.round(row.median_days)} days`;
  return [
    `Market signal for the angle "${row.angle}" (${ANGLE_THEMES[row.angle]}):`,
    `${row.ads} competitor ads in the Meta Ad Library use this angle, ${row.active} still running; median ${med} running; ${pct}% kept running ${SURVIVOR_DAYS}+ days.`,
    "This only tells you the angle tends to keep running. Write original copy in our brand's voice from our product facts. Do not imitate, paraphrase or reference any competitor or their ads.",
  ].join("\n");
}
