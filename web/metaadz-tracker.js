/*! MetaAdz first-party attribution tracker (no dependencies, ~3 KB minified).
 *
 * Install on every page of the site, after the Meta Pixel snippet:
 *   <script async src="/metaadz-tracker.js"
 *           data-site-key="pk_site_..."
 *           data-endpoint="https://<project-ref>.supabase.co/functions/v1/metaadz-track"
 *           data-consent="unknown"></script>
 *
 * What it does
 *  - Gives each browser a random anonymous id (first-party cookie, 1 year).
 *  - Captures UTMs, fbclid and the Pixel's _fbp/_fbc cookies (creates _fbc from fbclid if missing).
 *  - Sends them to your MetaAdz backend, which returns an attribution_id.
 *  - Exposes window.MetaAdz.checkoutMetadata() for your server to put into Stripe Checkout metadata,
 *    so the Stripe webhook can tie the paid order back to the ad that brought the visitor.
 *  - Collects no email, name or payment data.
 *
 * Consent: call MetaAdz.setConsent("granted" | "denied"). With "denied", no click ids or cookies
 * identifiers are sent and the backend strips them from Meta events.
 */
(function () {
  "use strict";
  if (window.MetaAdz && window.MetaAdz.__loaded) return;

  var script = document.currentScript || document.querySelector("script[data-site-key]");
  var SITE_KEY = script && script.getAttribute("data-site-key");
  var ENDPOINT = script && script.getAttribute("data-endpoint");
  var consent = (script && script.getAttribute("data-consent")) || "unknown";
  var AID_COOKIE = "_mz_aid";
  var ATTR_KEY = "_mz_attr";
  var YEAR = 365 * 24 * 3600;

  function getCookie(name) {
    var m = document.cookie.match(new RegExp("(?:^|; )" + name.replace(/[.$?*|{}()[\]\\/+^]/g, "\\$&") + "=([^;]*)"));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function rootDomain() {
    var h = location.hostname.split(".");
    return h.length > 2 ? "." + h.slice(-2).join(".") : location.hostname;
  }
  function setCookie(name, value, maxAge) {
    document.cookie = name + "=" + encodeURIComponent(value) + "; Max-Age=" + maxAge + "; Path=/; Domain=" + rootDomain() + "; SameSite=Lax; Secure";
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
  }
  function store(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  function load(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }

  var anonymousId = getCookie(AID_COOKIE) || load(AID_COOKIE) || uuid();
  setCookie(AID_COOKIE, anonymousId, YEAR);
  store(AID_COOKIE, anonymousId);

  var params = new URLSearchParams(location.search);
  var fbclid = params.get("fbclid");
  if (fbclid && consent !== "denied" && !getCookie("_fbc")) {
    setCookie("_fbc", "fb.1." + Date.now() + "." + fbclid, 90 * 24 * 3600);
  }

  var attributionId = load(ATTR_KEY);
  var userId = null;
  var resolveReady;
  var ready = new Promise(function (r) { resolveReady = r; });
  if (attributionId) resolveReady(attributionId);

  function payload() {
    var p = {
      site_key: SITE_KEY,
      anonymous_id: anonymousId,
      consent: consent,
      landing_url: location.href.split("#")[0].slice(0, 2000),
      referrer_url: document.referrer ? document.referrer.slice(0, 2000) : null,
      user_id: userId,
    };
    ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id"].forEach(function (k) {
      var v = params.get(k);
      if (v) p[k] = v;
    });
    if (consent !== "denied") {
      p.fbp = getCookie("_fbp");
      p.fbc = getCookie("_fbc");
      p.fbclid = fbclid;
    }
    return p;
  }

  var lastSent = "";
  function send() {
    if (!SITE_KEY || !ENDPOINT) return;
    var body = JSON.stringify(payload());
    if (body === lastSent) return;
    lastSent = body;
    fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: body, keepalive: true, credentials: "omit" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (j && j.attribution_id) {
          attributionId = j.attribution_id;
          store(ATTR_KEY, attributionId);
          resolveReady(attributionId);
        }
      })
      .catch(function () { /* never break the page */ });
  }

  send();
  // The Pixel may set _fbp a moment after load; send once more if it appears.
  setTimeout(function () { if (consent !== "denied" && getCookie("_fbp")) send(); }, 2500);

  window.MetaAdz = {
    __loaded: true,
    ready: ready,
    getAnonymousId: function () { return anonymousId; },
    getAttributionId: function () { return attributionId; },
    /** Link this browser to your site's own user/customer id (not an email). */
    identify: function (id) { userId = id ? String(id).slice(0, 200) : null; send(); },
    setConsent: function (state) {
      if (state !== "granted" && state !== "denied" && state !== "unknown") return;
      consent = state;
      send();
    },
    /** Values to pass to your server when it creates the Stripe Checkout Session. */
    checkoutMetadata: function () {
      return {
        attribution_id: attributionId || "",
        anonymous_id: anonymousId,
        event_source_url: location.href.split("#")[0].slice(0, 500),
        client_user_agent: navigator.userAgent.slice(0, 500),
      };
    },
    /** Optional browser Purchase on the thank-you page, de-duplicated with the server event. */
    trackPurchase: function (checkoutSessionId, value, currency) {
      if (typeof window.fbq !== "function" || !checkoutSessionId) return;
      window.fbq("track", "Purchase", { value: Number(value) || 0, currency: currency || "USD" }, { eventID: "purchase_" + checkoutSessionId });
    },
  };
})();
