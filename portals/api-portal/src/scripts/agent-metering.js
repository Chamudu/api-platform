/*
 * Copyright (c) 2026, WSO2 LLC. (http://www.wso2.com) All Rights Reserved.
 *
 * WSO2 LLC. licenses this file to you under the Apache License,
 * Version 2.0 (the "License"); you may not use this file except
 * in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied. See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

// An agent's rate card, shared by the Settings editor, the server's validation and the public agent
// page. The agent gives each feature it reports (a capability, or one of its outcomes) a number of
// units. Plans stay organization-wide: a usage plan prices the one "Agent units" meter, so what a
// feature costs on a plan is its units times the plan's price per unit. Nothing reports units yet,
// so these terms are a preview.
(function (root) {
  'use strict';
  const key = 'api-portal.wso2.com/agent-metering-v1';
  const reportFields = Object.freeze([
    Object.freeze({ field: 'Agent ID', eventKey: 'metadata.agentMetering.agentId' }),
    Object.freeze({ field: 'Capability ID', eventKey: 'metadata.agentMetering.capabilityId' }),
    Object.freeze({ field: 'Outcome ID', eventKey: 'metadata.agentMetering.outcomeId' }),
  ]);
  // The one meter every agent's units are counted on: a UNITS meter, adding up the units each report
  // carries (worked out by the platform from the rate card, never taken from the reporter).
  const UNITS_KEY = 'metadata.agentMetering.units';
  const UNITS_METER = Object.freeze({
    id: 'agent-units',
    displayName: 'Agent units',
    description: 'Units agents report for the capabilities and outcomes they run. Plans price these units.',
    type: 'UNITS',
    typeKey: UNITS_KEY,
    filterFields: reportFields.map(f => ({ field: f.field, eventKey: f.eventKey })),
  });
  const MAX_UNITS = 1000000;

  const fresh = () => ({ discoverable: true, capabilities: [] });
  const validText = (value, limit) => typeof value === 'string' && value.trim().length > 0
    && value.length <= limit && value.trim() === value;
  const validDescription = value => typeof value === 'string' && value.length <= 4096;
  // IDs are the values a report carries and a meter filters on, so they stay plain.
  const ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
  const toId = name => String(name || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 128).replace(/-+$/, '');
  const validUnits = value => Number.isSafeInteger(value) && value >= 1 && value <= MAX_UNITS;
  const UNITS_MESSAGE = 'a whole number of units from 1 to ' + MAX_UNITS.toLocaleString('en-US');

  function checkEntries(entries, kind, limit) {
    if (!Array.isArray(entries) || entries.length > limit) return 'Use up to ' + limit + ' ' + kind + ' entries.';
    const ids = new Set();
    for (const item of entries) {
      if (!item || !validText(item.name, 256) || !validDescription(item.description)) {
        return 'Give each ' + kind + ' a name (up to 256 characters) and a description of up to 4096 characters.';
      }
      if (typeof item.id !== 'string' || !ID.test(item.id)) {
        return 'Give each ' + kind + ' an ID of up to 128 lowercase letters, digits, dots, hyphens or underscores, starting with a letter or digit.';
      }
      if (ids.has(item.id)) return 'Each ' + kind + ' needs a unique ID.';
      ids.add(item.id);
    }
    return '';
  }

  // `partial` accepts outcomes that have no units yet (an offer saved before units, still being
  // edited); a saved rate card needs them.
  function validate(offer, { partial = false } = {}) {
    if (!offer || typeof offer.discoverable !== 'boolean') return 'Invalid offer visibility.';
    const problem = checkEntries(offer.capabilities, 'capability', 100);
    if (problem) return problem;
    for (const cap of offer.capabilities) {
      const outcomeProblem = checkEntries(cap.outcomes, 'outcome', 100);
      if (outcomeProblem) return cap.name + ': ' + outcomeProblem;
      if (cap.units !== undefined && !validUnits(cap.units)) {
        return cap.name + ': give every report ' + UNITS_MESSAGE + ', or leave it empty.';
      }
      // Units per report and outcomes are each optional, but a capability with neither is never
      // charged. Loading (`partial`) still accepts it, so a stored offer can be opened and fixed.
      if (!partial && cap.units === undefined && !cap.outcomes.length) {
        return cap.name + ': set units per report or add an outcome.';
      }
      for (const outcome of cap.outcomes) {
        if (outcome.units === undefined && partial) continue;
        if (!validUnits(outcome.units)) return cap.name + ' · ' + outcome.name + ': give the outcome ' + UNITS_MESSAGE + '.';
      }
      if (cap.rates !== undefined) return cap.name + ': prices now come from plans. Remove the capability’s rates.';
    }
    return '';
  }

  // Offers saved before units held money prices per plan (`rates`); those are dropped, and their
  // outcomes wait for units.
  function read(annotations) {
    if (!annotations || !Object.hasOwn(annotations, key)) return fresh();
    try {
      const offer = JSON.parse(annotations[key]);
      (offer?.capabilities || []).forEach(cap => { if (cap) delete cap.rates; });
      return validate(offer, { partial: true }) ? null : offer;
    } catch { return null; }
  }

  function write(doc, offer) {
    if (!offer) return;
    const problem = validate(offer);
    if (problem) throw new Error(problem);
    const annotations = doc.metadata.annotations || {};
    if (offer.capabilities.length) annotations[key] = JSON.stringify(offer);
    else delete annotations[key];
    if (Object.keys(annotations).length) doc.metadata.annotations = annotations;
    else delete doc.metadata.annotations;
  }

  // Always shown: `discoverable` is kept in stored offers for compatibility but no longer hides them.
  function publicCapabilities(annotations) {
    const offer = read(annotations);
    return offer ? offer.capabilities : [];
  }

  // ── The units meter ─────────────────────────────────────────────────────
  // Every Units meter counts agent units, whatever its ID: the IDs of an organization's Units meters
  // (`id` in the settings page's list, `handle` in a database row).
  function unitsMeterIds(meters) {
    return (meters || []).filter(m => m && m.type === UNITS_METER.type).map(m => m.id || m.handle);
  }
  // 'ready' (the organization has a Units meter), 'missing', or 'conflict' (none, and the ID the
  // editor would create is taken by another meter, such as a Tokens one made before Units existed).
  function unitsMeterState(meters) {
    if (unitsMeterIds(meters).length) return 'ready';
    return (meters || []).some(m => m && (m.id || m.handle) === UNITS_METER.id) ? 'conflict' : 'missing';
  }
  // The Units meters a price may be on: the given IDs, or the editor's own meter when none are known.
  const unitsIdSet = ids => new Set(ids && ids.length ? ids : [UNITS_METER.id]);

  // ── What a feature costs on a plan ──────────────────────────────────────
  // A plan price's filters name meter properties; the units meter's are the report fields.
  const DIMENSIONS = { 'agent id': 'agentId', 'capability id': 'capabilityId', 'outcome id': 'outcomeId' };

  // Whether a report with these values matches one price filter, as Moesif matches it: a report that
  // lacks the property matches no filter on it, not even an exclusion.
  function filterMatches(filter, dims) {
    const value = dims[DIMENSIONS[String(filter?.field || '').trim().toLowerCase()]];
    const values = Array.isArray(filter?.values) ? filter.values : [];
    if (value === undefined || value === null || value === '') return false;
    switch (String(filter.operator || '').toUpperCase()) {
      case 'EQUALS': return values[0] === value;
      case 'IN': return values.includes(value);
      case 'NOT_EQUALS': return values[0] !== value;
      case 'NOT_IN': return !values.includes(value);
      case 'STARTS_WITH': return typeof values[0] === 'string' && value.startsWith(values[0]);
      default: return false; // numeric comparisons never match an ID
    }
  }

  /**
   * How a plan charges one feature. `pricing` is the plan's pricing as the REST API returns it, or
   * null for a free plan; `dims` is { agentId, capabilityId, outcomeId }; `unitsMeters` the IDs of the
   * organization's Units meters (unitsMeterIds). Returns
   *   { kind: 'free' }  a free plan       { kind: 'flat' }  a flat rate plan
   *   { kind: 'none' }  a usage plan with no price for these units
   *   { kind: 'usage', currency, price }  the plan's price that counts them.
   * Plans refuse two prices that count the same report, so at most one matches.
   */
  function planPrice(pricing, dims, unitsMeters) {
    if (!pricing) return { kind: 'free' };
    if (pricing.pricingType === 'FLAT_RATE') return { kind: 'flat' };
    const ids = unitsIdSet(unitsMeters);
    const price = (pricing.prices || []).find(p => p && ids.has(p.meterId)
      && (p.filters || []).every(f => filterMatches(f, dims)));
    return price ? { kind: 'usage', currency: pricing.currency, price } : { kind: 'none' };
  }

  // Decimal strings, multiplied and divided exactly with BigInt: never through floating point.
  function decimal(text) {
    const [whole, fraction = ''] = String(text).split('.');
    return { n: BigInt(whole + fraction), scale: fraction.length };
  }
  function formatDecimal(n, scale) {
    const digits = n.toString().padStart(scale + 1, '0');
    const whole = scale ? digits.slice(0, -scale) : digits;
    const fraction = (scale ? digits.slice(-scale) : '').replace(/0+$/, '').padEnd(2, '0');
    return whole + '.' + fraction;
  }
  // amount × units ÷ per, kept to 12 decimal places (rounded half up), at least 2 shown.
  function times(amount, units, per = 1) {
    const { n, scale } = decimal(amount);
    const total = n * BigInt(units);
    if (per === 1) return formatDecimal(total, scale);
    const SCALE = 12n;
    const divisor = BigInt(per);
    const scaled = (total * 10n ** SCALE * 2n + divisor) / (2n * divisor);
    return formatDecimal(scaled, scale + Number(SCALE));
  }

  /**
   * What `units` cost under a usage price: { model: 'PER_UNIT', amount } (per report of the feature),
   * or { model, tiers: [{ upTo, amount, flatAmount }] } for VOLUME and GRADUATED, where a tier's
   * amount is what one report of the feature costs at that tier's unit price and `upTo` is in units.
   */
  function featureCharge(price, units) {
    if (!price || !validUnits(units)) return null;
    if (price.pricingModel === 'PER_UNIT') {
      return { model: 'PER_UNIT', amount: times(price.unitAmount || '0', units, price.unitQuantity || 1) };
    }
    return {
      model: price.pricingModel,
      tiers: (price.tiers || []).map(t => ({
        upTo: t.upTo ?? null,
        amount: t.unitAmount !== null && t.unitAmount !== undefined ? times(t.unitAmount, units) : null,
        flatAmount: t.flatAmount ?? null,
      })),
    };
  }

  const count = n => Number(n).toLocaleString('en-US');
  /**
   * What one report of a feature costs on a plan, as lines of text: a single line, or for a tiered
   * price its model and then a line per tier ("1,001–5,000 units: 0.50 USD").
   */
  function chargeSummary(pricing, dims, units, unitsMeters) {
    if (!validUnits(units)) return ['—'];
    const found = planPrice(pricing, dims, unitsMeters);
    if (found.kind === 'free') return ['Included (free plan)'];
    if (found.kind === 'flat') return ['Included in the plan fee'];
    if (found.kind === 'none') return ['Not charged on this plan'];
    const charge = featureCharge(found.price, units);
    if (charge.model === 'PER_UNIT') return [charge.amount + ' ' + found.currency];
    const ranges = tierRanges(charge.tiers);
    return [charge.model === 'VOLUME' ? 'Volume' : 'Graduated'].concat(charge.tiers.map((tier, i) => {
      const range = ranges[i];
      const parts = [];
      if (tier.amount !== null) parts.push(tier.amount + ' ' + found.currency);
      if (tier.flatAmount !== null) parts.push('+ ' + tier.flatAmount + ' ' + found.currency + ' for the tier');
      return range + ': ' + (parts.join(' ') || '0.00 ' + found.currency);
    }));
  }

  /**
   * One line for a units field: what one report costs on each plan the agent offers
   * ([{ name, pricing }]), grouped so it stays short: "= 0.50 USD on Pro · 0.00–0.50 USD on Grad, by
   * usage tier · not charged on Requests". Plans that include it (flat or free) are left out.
   * '' without units or plans, or when every plan includes it.
   */
  function inlineCharge(plans, dims, units, unitsMeters) {
    if (!validUnits(units) || !plans || !plans.length) return '';
    const priced = [];
    const notCharged = [];
    for (const plan of plans) {
      const found = planPrice(plan.pricing, dims, unitsMeters);
      if (found.kind === 'free' || found.kind === 'flat') continue;
      if (found.kind === 'none') { notCharged.push(plan.name); continue; }
      const charge = featureCharge(found.price, units);
      if (charge.model === 'PER_UNIT') {
        priced.push(charge.amount + ' ' + found.currency + ' on ' + plan.name);
        continue;
      }
      const amounts = charge.tiers.map(t => t.amount).filter(a => a !== null);
      const sorted = amounts.slice().sort((a, b) => Number(a) - Number(b));
      const span = !sorted.length ? '0.00' : sorted[0] === sorted[sorted.length - 1] ? sorted[0]
        : sorted[0] + '–' + sorted[sorted.length - 1];
      priced.push(span + ' ' + found.currency + ' on ' + plan.name + ', by usage tier');
    }
    const and = names => names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
    const parts = priced.slice();
    if (notCharged.length) parts.push('not charged on ' + and(notCharged));
    return parts.length ? '= ' + parts.join(' · ') : '';
  }

  /**
   * What one report costs on one plan, for consumers: { kind, text, note, min, currency }.
   *   kind 'usage': text is the amount ("0.52 USD"), or a range for a tiered price ("0.00–0.52 USD",
   *     note "by usage tier"); min is the lowest amount, to compare reports by.
   *   kind 'included': text "Included", note why (free plan, in the plan fee, or not priced on it).
   *   kind 'none': units are missing; text "—".
   */
  function reportPrice(pricing, dims, units, unitsMeters) {
    if (!validUnits(units)) return { kind: 'none', text: '—', note: '', min: null };
    const found = planPrice(pricing, dims, unitsMeters);
    if (found.kind !== 'usage') {
      const note = { free: 'Free plan', flat: 'In the plan fee' }[found.kind] || 'Not charged on this plan';
      return { kind: 'included', text: 'Included', note, min: null };
    }
    const charge = featureCharge(found.price, units);
    if (charge.model === 'PER_UNIT') {
      return { kind: 'usage', text: charge.amount + ' ' + found.currency, note: '', min: charge.amount, currency: found.currency };
    }
    const amounts = charge.tiers.map(t => t.amount ?? '0').sort((a, b) => Number(a) - Number(b));
    const low = amounts[0] || '0';
    const high = amounts[amounts.length - 1] || low;
    return { kind: 'usage', text: (low === high ? low : low + '–' + high) + ' ' + found.currency, note: 'by usage tier',
      min: low, currency: found.currency };
  }

  /**
   * The units one report of an outcome adds up: the capability's own units, charged on every report,
   * plus the outcome's (architecture §5: a single event). An outcome without valid units is returned
   * as it is, so callers show it as missing.
   */
  function reportUnits(cap, outcome) {
    if (!outcome) return cap.units;
    if (!validUnits(outcome.units) || !validUnits(cap.units)) return outcome.units;
    return cap.units + outcome.units;
  }

  const PERIODS = { MONTH: 'month', YEAR: 'year' };
  // A tier's range in units: "up to 1,000 units", "1,001–5,000 units", "above 5,000 units".
  function tierRanges(tiers) {
    let from = 0;
    return tiers.map(tier => {
      const upTo = tier.upTo ?? null;
      const range = upTo === null ? (from ? 'above ' + count(from) + ' units' : 'all units')
        : (from ? count(from + 1) + '–' : 'up to ') + count(upTo) + ' units';
      if (upTo !== null) from = upTo;
      return range;
    });
  }
  // One usage price as its price per unit, as lines of text.
  // A plan's amount as text with at least two decimals ("1" → "1.00", "0.015" stays), matching
  // the computed prices.
  function money(amount) {
    const text = String(amount ?? '0').trim();
    if (!/^\d+(\.\d+)?$/.test(text)) return text;
    const [whole, frac = ''] = text.split('.');
    return whole + '.' + frac.padEnd(2, '0');
  }
  function unitPriceLines(price, currency) {
    if (price.pricingModel === 'PER_UNIT') {
      const per = price.unitQuantity > 1 ? count(price.unitQuantity) + ' units' : 'unit';
      return [money(price.unitAmount || '0') + ' ' + currency + ' per ' + per];
    }
    const ranges = tierRanges(price.tiers || []);
    return [price.pricingModel === 'VOLUME' ? 'Volume' : 'Graduated'].concat((price.tiers || []).map((t, i) => {
      const parts = [];
      const zero = !/[1-9]/.test(String(t.unitAmount ?? ''));
      if (t.unitAmount !== null && t.unitAmount !== undefined && !zero) parts.push(money(t.unitAmount) + ' ' + currency + ' per unit');
      if (t.flatAmount !== null && t.flatAmount !== undefined) parts.push('+ ' + money(t.flatAmount) + ' ' + currency + ' for the tier');
      return ranges[i] + ': ' + (parts.join(' ') || 'free');
    }));
  }

  /**
   * What a plan charges for an agent's units, as lines of text, for a column heading: its price per
   * unit (and how it is billed), "Free", a flat fee that includes the features, or why it charges none.
   * Only prices that can apply to this agent count (a price filtered to another agent does not).
   */
  function planUnitSummary(pricing, agentId, unitsMeters) {
    if (!pricing) return ['Free plan'];
    const period = PERIODS[pricing.billingPeriod] || String(pricing.billingPeriod || 'month').toLowerCase();
    if (pricing.pricingType === 'FLAT_RATE') return [money(pricing.flatAmount) + ' ' + pricing.currency + ' per ' + period, 'Features included'];
    const agentOnly = f => DIMENSIONS[String(f?.field || '').trim().toLowerCase()] !== 'agentId' || filterMatches(f, { agentId });
    const ids = unitsIdSet(unitsMeters);
    const prices = (pricing.prices || []).filter(p => p && ids.has(p.meterId) && (p.filters || []).every(agentOnly));
    if (!prices.length) return ['No price for agent units'];
    if (prices.length > 1) return ['Price per unit depends on the capability or outcome', 'Billed every ' + period];
    return unitPriceLines(prices[0], pricing.currency).concat(['Billed every ' + period]);
  }

  const api = {
    key, read, write, validate, publicCapabilities, reportFields, toId, validUnits, MAX_UNITS,
    UNITS_METER, unitsMeterIds, unitsMeterState, planPrice, featureCharge, chargeSummary, inlineCharge, reportUnits, reportPrice, planUnitSummary,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.agentMetering = api;
})(typeof window === 'undefined' ? null : window);
