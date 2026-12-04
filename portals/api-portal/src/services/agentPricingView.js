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
'use strict';

const agentMetering = require('../scripts/agent-metering');
const { billedLabel, feeLabel, formatAmount } = require('../utils/pricingLabels');

// The agent page's Pricing section, one plan at a time (the plan bar's drop-down). Consumers read
// the same words as the publisher's editor: capability, outcome and unit; one report is "one use".
//   plans: [{ id, name, summary, current, selected }]: it opens on the caller's own plan, else the
//     first plan that prices agent units, else the first plan.
//   capabilities: [{ id, name, units, head, rows }]
//     rows: each the full price of one use that ends with an outcome, [{ name, description, units,
//       prices }]: the outcome's units are its own plus the capability's (reportUnits). No rows when
//       the capability has units of its own and no outcomes: its line carries its units and price.
//     head: the capability line's price per plan: without outcomes, its price (note "per use", or
//       "by usage tier" on a tiered plan); with outcomes, its base price (note "base
//       price, included") when it has units of its own that the plan charges for, else nothing: the outcomes
//       carry the prices. Each price per plan is { plan, selected, text, note }.
//   panels: the plan pricing dialog, one panel per plan, its prices grouped by meter:
//     [{ id, name, current, selected, billing, fee, capabilities, meters }]
//     billing: "No charge", or how the plan is billed ("Billed monthly"); fee: a flat rate plan's fee.
//     capabilities: when the agent has some, { open, list }: each capability's price on this plan,
//       { name, price, note, described, rows: [{ name, description, price, note }] }. A card with
//       outcomes folds behind an arrow; cards start open when there are three or fewer (open).
//       described: whether any outcome has a description (the card then has a Description column).
//       Consumers see prices per
//       use only; capability units stay the publisher's.
//     meters: the plan's other usage prices (plans priced on several meters), each { name, text,
//       tiers, hint } as planPresentation's priceSections give them.
function build(caps, plans, agentId, unitsMeters, subscriptions) {
    caps = caps || [];
    plans = plans || [];
    const count = (n) => (agentMetering.validUnits(n) ? Number(n).toLocaleString('en-US') : '—');
    const subscribed = new Set((subscriptions || []).map((sub) => sub.policyName).filter(Boolean));
    // What one use costs on a plan, its amounts as the portal shows money ("$0.52", "$0.00–$0.52").
    const price = (plan, dims, n) => {
        const found = agentMetering.reportPrice(plan.pricing || null, dims, n, unitsMeters);
        if (found.kind !== 'usage') return found;
        const amounts = found.text.slice(0, -(found.currency.length + 1)).split('–');
        return { ...found, text: amounts.map((amount) => formatAmount(amount, found.currency)).join('–') };
    };
    const priced = (plan) => caps.some((cap) => price(plan, { agentId, capabilityId: cap.id }, 1).kind === 'usage'
        || cap.outcomes.some((o) => price(plan, { agentId, capabilityId: cap.id, outcomeId: o.id }, 1).kind === 'usage'));
    const chosen = (plans.find((plan) => subscribed.has(plan.id)) || plans.find(priced) || plans[0] || {}).id;
    const switcher = plans.map((plan) => ({
        id: plan.id,
        name: plan.displayName || plan.id,
        summary: agentMetering.planUnitSummary(plan.pricing || null, agentId, unitsMeters).join(' · '),
        current: subscribed.has(plan.id),
        selected: plan.id === chosen,
    }));
    const shown = (raw) => raw.map((r, i) => ({
        plan: plans[i].id, selected: plans[i].id === chosen, text: r.text, note: r.kind === 'usage' ? r.note : '',
    }));

    const capabilities = caps.map((cap) => {
        const own = agentMetering.validUnits(cap.units);
        const single = own && !cap.outcomes.length; // its own line says it all
        // A use without an outcome costs only the base CU; the outcomes say what a use costs, so it
        // gets no row of its own, except as the capability's line when it has no outcomes.
        const rows = [];
        if (single) {
            const dims = { agentId, capabilityId: cap.id };
            rows.push({ name: cap.name, description: '', units: count(cap.units), total: cap.units, dims,
                raw: plans.map((plan) => price(plan, dims, cap.units)) });
        }
        cap.outcomes.forEach((o) => {
            const total = agentMetering.reportUnits(cap, o);
            const dims = { agentId, capabilityId: cap.id, outcomeId: o.id };
            rows.push({ name: o.name, description: o.description, units: count(total), total, dims,
                raw: plans.map((plan) => price(plan, dims, total)) });
        });
        const head = plans.map((plan, i) => {
            let text = '';
            let note = '';
            if (single) {
                const only = rows[0].raw[i];
                text = only.text;
                note = only.kind === 'usage' ? only.note || 'per use' : '';
            } else if (own) {
                // Its base price: what every use costs, already in each outcome's price below. Where
                // the plan includes capability use, the outcomes already say so.
                const base = price(plan, { agentId, capabilityId: cap.id }, cap.units);
                if (base.kind === 'usage') {
                    text = base.text;
                    note = 'base price, included';
                }
            }
            return { plan: plan.id, selected: plan.id === chosen, text, note };
        });
        return {
            id: cap.id,
            name: cap.name,
            units: single ? count(cap.units) : '',
            head,
            rows: single ? [] : rows.map(({ raw, total, dims, ...row }) => ({ ...row, prices: shown(raw) })),
        };
    });


    const unitsIds = new Set(unitsMeters && unitsMeters.length ? unitsMeters : [agentMetering.UNITS_METER.id]);
    const panels = plans.map((plan, i) => {
        const pricing = plan.pricing || null;
        const flat = pricing && pricing.pricingType === 'FLAT_RATE';
        const fee = flat ? feeLabel(pricing.flatAmount, pricing.currency, pricing.billingPeriod) : null;
        return {
            id: plan.id,
            name: switcher[i].name,
            current: switcher[i].current,
            selected: switcher[i].selected,
            billing: !pricing ? 'No charge' : (s => s.charAt(0).toUpperCase() + s.slice(1))(billedLabel(pricing.billingPeriod)),
            fee,
            capabilities: capabilities.length ? {
                open: capabilities.length <= 3,
                list: capabilities.map((cap) => ({
                    name: cap.name,
                    price: cap.head[i].text,
                    note: cap.head[i].note,
                    described: cap.rows.some((row) => row.description),
                    rows: cap.rows.map((row) => ({ name: row.name, description: row.description,
                        price: row.prices[i].text, note: row.prices[i].note })),
                })),
            } : null,
            meters: (plan.priceSections || []).filter((section) => !unitsIds.has(section.meterId)),
        };
    });
    return { plans: switcher, capabilities, panels, open: capabilities.length <= 3 };
}

module.exports = { build };
