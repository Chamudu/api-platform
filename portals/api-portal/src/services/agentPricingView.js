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

// The agent page's Pricing section, one plan at a time (the plan bar's drop-down). Consumers read
// the same words as the publisher's editor: capability, outcome and unit; one report is "one use".
//   plans: [{ id, name, summary, current, selected }]: it opens on the caller's own plan, else the
//     first plan that prices agent units, else the first plan.
//   capabilities: [{ id, name, description, units, head, rows }]
//     rows: each the full price of one use that ends that way, [{ name, description, units, prices }]:
//       "No outcome reported" (the capability's own units, when it has some) and then each outcome,
//       whose units are its own plus the capability's (reportUnits). No rows when the capability has
//       units of its own and no outcomes: its line carries its units and price.
//     head: the capability line's price per plan: its price, "from" its cheapest row, or "Included".
//     Each price per plan is { plan, selected, text, note } (note "by usage tier" on a tiered plan).
//   cardLines: the line each plan card adds ("From 1.00 USD per use"), by plan ID.
function build(caps, plans, agentId, unitsMeters, subscriptions) {
    caps = caps || [];
    plans = plans || [];
    const count = (n) => (agentMetering.validUnits(n) ? Number(n).toLocaleString('en-US') : '—');
    const subscribed = new Set((subscriptions || []).map((sub) => sub.policyName).filter(Boolean));
    const price = (plan, dims, n) => agentMetering.reportPrice(plan.pricing || null, dims, n, unitsMeters);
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
    // The cheapest of some prices on one plan, or null.
    const cheapest = (prices) => prices.filter((p) => p.kind === 'usage').sort((a, b) => Number(a.min) - Number(b.min))[0] || null;

    const capabilities = caps.map((cap) => {
        const own = agentMetering.validUnits(cap.units);
        const rows = [];
        if (own) {
            rows.push({ name: 'No outcome reported', description: '', units: count(cap.units),
                raw: plans.map((plan) => price(plan, { agentId, capabilityId: cap.id }, cap.units)) });
        }
        cap.outcomes.forEach((o) => {
            const total = agentMetering.reportUnits(cap, o);
            rows.push({ name: o.name, description: o.description, units: count(total),
                raw: plans.map((plan) => price(plan, { agentId, capabilityId: cap.id, outcomeId: o.id }, total)) });
        });
        const single = own && !cap.outcomes.length; // its own line says it all
        const head = plans.map((plan, i) => {
            const prices = rows.map((r) => r.raw[i]);
            const low = cheapest(prices);
            let text = '';
            if (single) text = prices[0].text;
            else if (low) text = `${rows.length > 1 ? 'from ' : ''}${low.min} ${low.currency}`;
            else if (prices.some((p) => p.kind === 'included')) text = 'Included';
            return { plan: plan.id, selected: plan.id === chosen, text };
        });
        return {
            id: cap.id,
            name: cap.name,
            description: cap.description,
            units: single ? count(cap.units) : '',
            head,
            rows: single ? [] : rows.map(({ raw, ...row }) => ({ ...row, prices: shown(raw) })),
            all: plans.map((plan, i) => rows.map((r) => r.raw[i])),
        };
    });

    const cardLines = {};
    plans.forEach((plan, i) => {
        const prices = capabilities.flatMap((cap) => cap.all[i]);
        const low = cheapest(prices);
        if (low) cardLines[plan.id] = `From ${low.min} ${low.currency} per use`;
        else if (prices.some((p) => p.kind === 'included')) cardLines[plan.id] = 'Capabilities included';
    });
    capabilities.forEach((cap) => { delete cap.all; });
    return { plans: switcher, capabilities, cardLines, open: capabilities.length <= 3 };
}

module.exports = { build };
