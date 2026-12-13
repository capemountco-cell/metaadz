# Website integration (start with ourchristmasstory.org)

Three small changes on the website connect a paid Stripe order back to the Meta ad that brought the visitor.
Nothing here sends emails, names or card data to Meta from the browser.

## 1. Add the tracker to every page

Put it after the Meta Pixel base code. Get `data-site-key` and the endpoint from the app:
**Settings → Site → Tracker**.

```html
<script async src="https://ourchristmasstory.org/metaadz-tracker.js"
        data-site-key="pk_site_REPLACE_ME"
        data-endpoint="https://<project-ref>.supabase.co/functions/v1/metaadz-track"
        data-consent="unknown"></script>
```

Host `web/metaadz-tracker.js` on the site (copy it into the site's `public/` folder).
If you have a cookie banner, call `MetaAdz.setConsent("granted")` or `MetaAdz.setConsent("denied")` when the visitor chooses.

## 2. Pass attribution into Stripe Checkout

When the browser asks your server to start checkout, send `MetaAdz.checkoutMetadata()` along:

```js
// browser
const meta = window.MetaAdz ? window.MetaAdz.checkoutMetadata() : {};
await fetch("/api/create-checkout", { method: "POST", body: JSON.stringify({ priceId, meta }) });
```

and copy it into the Checkout Session's `metadata` on the server (for subscriptions also into
`subscription_data.metadata`):

```ts
// server (Node / Supabase Edge Function / Lovable backend)
const session = await stripe.checkout.sessions.create({
  mode: "payment",
  line_items: [{ price: priceId, quantity: 1 }],
  success_url: "https://ourchristmasstory.org/thanks?session_id={CHECKOUT_SESSION_ID}",
  cancel_url: "https://ourchristmasstory.org/",
  client_reference_id: internalUserId,            // your own user/order id, optional
  metadata: {
    attribution_id: meta.attribution_id ?? "",
    anonymous_id: meta.anonymous_id ?? "",
    event_source_url: meta.event_source_url ?? "",
    client_user_agent: meta.client_user_agent ?? "",
  },
});
```

Stripe metadata values are limited to 500 characters; the tracker already trims them.

## 3. (Optional) Browser Purchase with de-duplication

If the Pixel fires `Purchase` on the thank-you page, use the same event id as the server so Meta counts it once:

```js
MetaAdz.trackPurchase(new URLSearchParams(location.search).get("session_id"), 49.90, "USD");
```

The server-side event is sent from the Stripe webhook either way, so purchases are recorded even if
the buyer never returns to the thank-you page.

## 4. Stripe webhook

In Stripe → Developers → Webhooks, add the endpoint shown in the app (**Settings → Stripe**):
`https://<project-ref>.supabase.co/functions/v1/metaadz-stripe-webhook?site=<site_id>` with these events:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `invoice.paid`
- `charge.refunded`
- `charge.dispute.created`
- `charge.dispute.closed`

Paste the endpoint's signing secret (`whsec_...`) into the app. A restricted Stripe key is optional (used only for
the connection test).

## 5. Verify before spending

1. In Meta Events Manager → Test events, copy the test code into **Settings → Site → CAPI test code**.
2. Tap **Send test Purchase** in the app and confirm it shows up in Events Manager.
3. Make a real test-mode Checkout; the Conversions screen should show the payment, its attribution fields and
   "Sent to Meta".
4. Remove the test code before launch.
