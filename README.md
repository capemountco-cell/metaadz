# MetaAdz — Stripe → Meta Ads conversion tracker

Native iPhone/iPad and Mac apps that show what your Meta ads actually earn in Stripe, publish new ads (always paused first), and run guarded automation. First site: **ourchristmasstory.org**; any number of sites can be added.

```
ios/        SwiftUI iPhone/iPad app (iOS 17+)
macos/      SwiftUI Mac app (macOS 14+)
Shared/     Swift package: MetaAdzKit (API client, auth, models) + MetaAdzUI (all screens)
supabase/   Postgres schema + RLS, Edge Functions (api, stripe-webhook, track, cron)
backend/    Unit tests for the pure server logic (node --test)
web/        Website tracker (metaadz-tracker.js) + integration guide
project.yml XcodeGen project for both apps
```

## How it works

| Data | Source of truth | Shown as |
|---|---|---|
| Purchases, revenue, refunds, disputes | Stripe webhooks (signature-verified, idempotent) | **Stripe** badge |
| Spend, impressions, clicks, Meta-attributed purchases | Meta Insights API (synced every 30 min) | **Meta** badge |
| Which ad a Stripe payment came from | First-party UTMs (`utm_content={{ad.id}}`) captured by the site tracker | Attribution coverage % |

- **CPA** = spend ÷ purchases. Shows "No purchases" instead of a number when purchases are 0.
- **ROAS** always labels its numerator (Stripe revenue vs. Meta-attributed value).
- Renewals are tracked separately and never counted as new purchases.
- Each confirmed purchase is sent to the Meta Conversions API with the same `event_id` as the browser Pixel (`purchase_<checkout_session_id>`) so Meta deduplicates. Email/IDs are SHA-256 hashed; card data is never sent; consent "denied" strips identifiers.

### Automation safety

Default mode is **dry run** (recommend only). Other modes: **approval** (you approve each change) and **bounded auto** (requires an account daily budget cap). Every rule is deterministic and audited, and never uses CTR. Guards: kill switch, stale-insights block, per-object cooldowns, one open action per object, max actions/day, account cap, low attribution coverage → recommend only, no scaling right before the season end. Every executed change stores its previous value and can be rolled back. New Meta objects are always created **PAUSED**.

Starter policy (seeded for ourchristmasstory.org): pause an ad after ≥ 3 days and spend ≥ 2× target CPA with zero Stripe purchases; target CPA $25; season ends 2026‑12‑25.

## Backend setup (Supabase)

MetaAdz can share a Supabase project with other apps: every table, function, Edge Function, Vault entry and
secret is prefixed `metaadz`, so nothing collides (it currently lives in the `fillsign` project).

1. Apply `supabase/migrations/*.sql` (`supabase db push`, or the SQL editor). Migration `…000002` generates the
   token-encryption key and cron secret **inside Vault**; no one ever types or sees them.
2. Set Edge Function secrets in the Supabase dashboard (**Edge Functions → Secrets**). Never put these in the apps or git:

| Secret | Required | Purpose |
|---|---|---|
| `METAADZ_META_APP_ID`, `METAADZ_META_APP_SECRET` | yes | Your Meta app (Marketing API + Facebook Login for Business). |
| `METAADZ_ALLOWED_EMAILS` | recommended | Comma-separated accounts allowed to use MetaAdz (the project's login is shared with other apps). |
| `METAADZ_META_LOGIN_CONFIG_ID` | optional | Facebook Login for Business configuration id. |
| `METAADZ_META_REDIRECT_URI` | optional | OAuth callback override (default `…/functions/v1/metaadz-api/connections/meta/callback`; add it to the Meta app's valid redirect URIs). |
| `METAADZ_META_GRAPH_VERSION` | optional | Defaults to `v24.0`. |
| `OPENAI_API_KEY` | optional | Enables "Draft with AI" creative variations (already set in fillsign). `METAADZ_OPENAI_MODEL` overrides the default model (`gpt-5`). |
| `METAADZ_STRIPE_WEBHOOK_SECRET` | optional | Fallback signing secret for the primary site; normally entered per site in the app. |

3. Deploy functions: `supabase functions deploy metaadz-api metaadz-stripe-webhook metaadz-track metaadz-cron`
   (`supabase/config.toml` turns off gateway JWT checks for these because each verifies its callers itself).
4. Schedule sync + automation: replace `<PROJECT_REF>` in `supabase/setup/cron.sql` and run it.

## Connect a site (in the app)

1. Open the app → enter the Supabase URL and **publishable** key (public identifiers) → create an account.
2. Add the site (`ourchristmasstory.org` seeds the copy kit, starter rules and season settings).
3. **Settings → Stripe**: create the webhook endpoint shown, paste its `whsec_…` signing secret (optionally a read-only restricted key). The secret goes straight to your server and is stored encrypted.
4. **Settings → Meta**: "Connect with Facebook" (Meta's own login page) or paste a Business Manager system-user token; choose the ad account, Pixel and Page.
5. **Settings → Website tracker**: add the snippet and Checkout metadata — see [`web/INTEGRATION.md`](web/INTEGRATION.md).
6. **Meta → Send a test Purchase event** with a test event code to check Events Manager.

## Building the apps

CI (`.github/workflows/ci.yml`) runs on GitHub's macOS runners: shared package tests, XcodeGen, an unsigned iOS build packaged as `MetaAdz-unsigned.ipa`, and an ad-hoc signed Mac app packaged as `MetaAdz-macOS.dmg`. Download them from the run's **Artifacts**.

Local build: `brew install xcodegen && xcodegen generate && open MetaAdz.xcodeproj`.

To skip the server screen, set `MetaAdzSupabaseURL` and `MetaAdzPublishableKey` in `project.yml` (public values only).

### Install on iPhone with Sideloadly

1. Download `MetaAdz-iOS-unsigned-ipa` from the CI run and unzip it to get `MetaAdz-unsigned.ipa`.
2. Install [Sideloadly](https://sideloadly.io) on your Mac/PC, connect the iPhone by cable and trust the computer.
3. Drag the `.ipa` into Sideloadly, enter your Apple ID (Sideloadly signs it with a free or paid developer certificate), click **Start**.
4. On the iPhone: **Settings → General → VPN & Device Management** → trust your Apple ID's developer profile. On iOS 16+ also enable **Settings → Privacy & Security → Developer Mode**.
5. Free Apple IDs expire sideloaded apps after 7 days; re-sign with Sideloadly to refresh.

### Install on Mac

Open `MetaAdz-macOS.dmg` and drag MetaAdz to Applications. It is ad-hoc signed (not notarized), so the first time **right-click → Open** (or System Settings → Privacy & Security → Open Anyway).

## Tests

```sh
cd backend && npm test                                       # server logic
cd supabase/functions && deno check api/index.ts stripe-webhook/index.ts track/index.ts cron/index.ts
cd Shared && swift test                                      # on macOS
./scripts/secret-scan.sh .                                   # no secret-shaped values in the tree
```

## Not yet built

- Push notifications (APNs) — alerts are in-app for now.
- Notarized/App Store distribution (needs an Apple Developer team).
- Video upload for ads (copy kit includes video hooks/briefs; image ads only today).
