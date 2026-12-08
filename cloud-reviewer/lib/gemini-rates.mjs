// The LIST price is every review's cost_usd, whoever pays, so reviewers compare. A DISCOUNT stays beside it with
// its days, never folded in. A module, not JSON: the Cloud Run image copies lib/ whole.
import { reviewerSetting } from './reviewer-settings.mjs';

// The long tier is PER REQUEST, above this prompt size, never per run.
export const LONG_PROMPT = 200_000;

export const GEMINI_RATES = {
  currency: 'USD',
  per: 'million tokens',
  source: 'Cloud Billing catalogue, the Vertex AI SKUs each model names below (https://cloud.google.com/vertex-ai/generative-ai/pricing)',
  read: '2026-10-14',
  models: {
    'gemini-3.1-pro-preview': {
      input: 2.0,
      cached: 0.2,
      output: 12.0,
      long: { input: 4.0, cached: 0.4, output: 18.0 },
      source: '"Gemini 3.0 / 3.1 Pro Text Input - Predictions" EAC4-305F-1249, "Text Input Caching" 8308-9CED-8950, "Text Output - Predictions" 2737-2D33-D986; above 200k in one request: "Text Input (Long) - Predictions" E0A5-FB5D-79F4, "Text Input Caching (Long)" 8A47-3936-DC92, "Text Output (Long) - Predictions" 3CE8-93F8-3C8F',
      read: '2026-10-14',
    },
    'gemini-4-argon': {
      input: 4.0,
      cached: 0.2,
      output: 20.0,
      source: '"Gemini 4 Argon Global Text Input - Online Predictions" 3BAE-62B7-C9B9, "Global Text Input Caching Online" 3B3E-7322-E883, "Global Text Output - Online Predictions" 1E84-F91D-8B95',
      read: '2026-10-14',
    },
    // Flat, global endpoint; the bill of 2026-12-04 charged exactly list, with no discount (rt#2044).
    'gemini-4-neon': {
      input: 3.0,
      cached: 0.15,
      output: 15.0,
      source: 'Cloud Billing catalogue and the Vertex AI pricing page: Gemini 4 Neon global text input BD37-A5DA-7EB1, input caching FEAF-9EAF-DE2D, text output 6C09-0CBD-7C87',
      read: '2026-12-04',
    },
    'gemini-4-hydrogen': {
      input: 1.5,
      cached: 0.075,
      output: 7.5,
      source: 'Cloud Billing catalogue and the Vertex AI pricing page: Gemini 4 Hydrogen global text input F4D7-3BA1-107D, input caching 5B21-AB3A-5B24, text output E576-C50D-41EF',
      read: '2026-12-04',
    },
  },
  // `factor` is what is left of list; `from`/`until` are RT_TIME_ZONE days, both inside. No `from`: NOT in force.
  // quality/views/reviewer_discounts.sql carries the same rows, and a test holds the two equal.
  discounts: [
    {
      name: 'gemini-3.1-pro-50-off-2026',
      reviewer: 'gemini',
      model: 'gemini-3.1-pro-preview',
      factor: 0.5,
      from: null,
      until: '2026-12-31',
      source: 'the owner, 2026-10-13, issue #896: "Gemini 3.1 Pro carries a 50% discount to the end of 2026". Stated by the owner, not read off a price page by a session.',
      read: '2026-10-13',
      // No `from`: the bill shows Pro at full list; set it to the first day the bill shows the 50% on the Pro SKUs.
      billChecked: '2026-10-14',
      onTheBill: false,
    },
    {
      name: 'gemini-4-argon-50-off-launch',
      reviewer: 'gemini',
      model: 'gemini-4-argon',
      factor: 0.5,
      from: '2026-10-14',
      until: '2026-11-30',
      source: 'Vertex AI pricing, Gemini 4 Argon launch price "$2 / $0.10 cached / $10 per 1M through 2026-11-30, then $4 / $0.20 / $20" (read 2026-10-14, issue #974); on the bill as the DISCOUNT credit "Gemini 4 Argon Price Promotion - 50% off".',
      read: '2026-10-14',
      billChecked: '2026-10-14',
      onTheBill: true,
    },
  ],
};

// Null for a model with no price, never an invented one; costOf's costUsd is then null, never 0.
export const listPrice = (model, rates = GEMINI_RATES) => rates.models?.[model] ?? null;

// 'flat': one price. 'base': no request above LONG_PROMPT, proven. 'long': the largest is above, the whole run priced
// long (an upper bound). 'assumed': the total is above and no request's size is known: base, as the bill charges.
export function priceTier(tokens, model, rates = GEMINI_RATES) {
  const p = listPrice(model, rates);
  if (!p) return null;
  if (!p.long) return 'flat';
  if (Number.isFinite(tokens.largestPrompt)) return tokens.largestPrompt > LONG_PROMPT ? 'long' : 'base';
  return (tokens.input ?? 0) + (tokens.cached ?? 0) <= LONG_PROMPT ? 'base' : 'assumed';
}

export function zoneDay(at, zone = reviewerSetting('RT_TIME_ZONE')) {
  const t = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(t.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

// Of two overlapping discounts, the lower factor applies, once.
export function discountOn(model, at, rates = GEMINI_RATES) {
  const day = zoneDay(at);
  if (!day) return null;
  const inForce = (rates.discounts ?? []).filter((d) => d.model === model && d.from && d.until && d.from <= day && day <= d.until && Number.isFinite(d.factor));
  return inForce.sort((x, y) => x.factor - y.factor)[0] ?? null;
}

export function costOf(tokens, model, at, rates = GEMINI_RATES) {
  const base = listPrice(model, rates);
  if (!base) return { costUsd: null, costEffectiveUsd: null, discount: null, tier: null };
  const tier = priceTier(tokens, model, rates);
  const p = tier === 'long' ? base.long : base;
  const round = (v) => Math.round(v * 1000) / 1000;
  const list = ((tokens.input ?? 0) * p.input + (tokens.cached ?? 0) * p.cached + (tokens.output ?? 0) * p.output) / 1e6;
  const d = discountOn(model, at, rates);
  return { costUsd: round(list), costEffectiveUsd: round(list * (d ? d.factor : 1)), discount: d ? { name: d.name, factor: d.factor, until: d.until } : null, tier };
}
