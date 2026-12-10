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

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Handlebars = require('handlebars');
const view = require('./agentPricingView');

const usage = (prices) => ({ pricingType: 'USAGE_BASED', currency: 'USD', billingPeriod: 'MONTH', prices });
const perUnit = (unitAmount) => ({ meterId: 'capability-weight', filters: [], pricingModel: 'PER_UNIT', unitAmount, unitQuantity: 1 });
const plans = [
    { id: 'free', displayName: 'Free', pricing: null },
    { id: 'pro', displayName: 'Pro', pricing: usage([perUnit('0.01')]) },
    { id: 'grad', displayName: 'Grad', pricing: usage([{ meterId: 'capability-weight', filters: [], pricingModel: 'GRADUATED',
        tiers: [{ upTo: 1000, unitAmount: '0', flatAmount: null }, { upTo: null, unitAmount: '0.01', flatAmount: null }] }]) },
];
const caps = [
    { id: 'convert', name: 'Convert document', description: 'Converts files', weight: 2, outcomes: [
        { id: 'pdf', name: 'To PDF', description: '', weight: 50 },
        { id: 'json', name: 'To JSON', description: '', weight: 4 },
    ] },
    { id: 'triage', name: 'Triage', description: '', outcomes: [{ id: 'done', name: 'Done', description: '', weight: 3 }] },
];
const find = (prices, plan) => prices.find((p) => p.plan === plan);

test('opens on the first plan that prices capability weight, or on the caller\'s own plan', () => {
    assert.deepEqual(view.build(caps, plans, 'support', [], []).plans.map((p) => [p.id, p.selected]),
        [['free', false], ['pro', true], ['grad', false]]);
    const mine = view.build(caps, plans, 'support', [], [{ policyName: 'grad' }]);
    assert.equal(mine.plans.find((p) => p.selected).id, 'grad');
    assert.equal(mine.plans.find((p) => p.id === 'grad').current, true);
});

test('each row is the full price of one use that ends with an outcome, the base weight included', () => {
    const { capabilities } = view.build(caps, plans, 'support', [], []);
    const [convert, triage] = capabilities;
    // A use without an outcome gets no row: the outcomes say what a use costs.
    assert.deepEqual(convert.rows.map((r) => [r.name, r.weight]), [['To PDF', '52'], ['To JSON', '6']]);
    const [pdf] = convert.rows;
    assert.deepEqual([find(pdf.prices, 'pro').text, find(pdf.prices, 'pro').note], ['$0.52', '']);
    assert.deepEqual([find(pdf.prices, 'free').text, find(pdf.prices, 'free').note], ['Included', '']);
    assert.deepEqual([find(pdf.prices, 'grad').text, find(pdf.prices, 'grad').note], ['$0.00–$0.52', 'by usage tier']);
    // With weight of its own, the capability's line is its base price: already in each outcome's.
    assert.deepEqual([find(convert.head, 'pro').text, find(convert.head, 'pro').note], ['$0.02', 'base price, included']);
    // Where the plan includes capability use, the outcomes say so; the line has no price.
    assert.deepEqual([find(convert.head, 'free').text, find(convert.head, 'free').note], ['', '']);
    // No weight of its own: no price on its line, no "from"; its outcomes carry the prices.
    assert.deepEqual(triage.rows.map((r) => [r.name, r.weight]), [['Done', '3']]);
    assert.deepEqual([find(triage.head, 'pro').text, find(triage.head, 'pro').note], ['', '']);
});

test('a capability with weight and no outcomes is one line', () => {
    const one = [{ id: 'm', name: 'Match', weight: 4, outcomes: [] }];
    const [match] = view.build(one, plans, 's', [], []).capabilities;
    assert.deepEqual([match.rows.length, match.weight, find(match.head, 'pro').text], [0, '4', '$0.04']);
    assert.equal(find(match.head, 'pro').note, 'per use');
});

test('each plan gets a dialog panel: its fee, its capability prices, and its other meters', () => {
    const flat = { id: 'team', displayName: 'Team', pricing: { pricingType: 'FLAT_RATE', currency: 'USD', billingPeriod: 'MONTH', flatAmount: '20', prices: [] } };
    const requests = { meterId: 'requests', name: 'Requests', text: '$0.001 per request', tiers: null, hint: null };
    const multi = { ...plans[1], priceSections: [{ meterId: 'capability-weight', name: 'Capability weight', text: 'x' }, requests] };
    const { panels } = view.build(caps, [plans[0], multi, flat], 'support', [], [{ policyName: 'team' }]);
    assert.deepEqual(panels.map((p) => [p.id, p.billing, p.fee, p.current, p.selected]),
        [['free', 'No charge', null, false, false], ['pro', 'Billed monthly', null, false, false], ['team', 'Billed monthly', '$20.00 / month', true, true]]);
    // The capability weight meter is the Capability use section, not one of the other meters.
    assert.deepEqual(panels[1].meters, [requests]);
    const [convert, triage] = panels[1].capabilities.list;
    assert.deepEqual([convert.price, convert.note], ['$0.02', 'base price, included']);
    assert.deepEqual(convert.rows.map((r) => [r.name, r.price]), [['To PDF', '$0.52'], ['To JSON', '$0.06']]);
    assert.deepEqual([triage.price, triage.rows.length], ['', 1]);
    // A free plan: the outcomes say "Included"; the capability's line has no price.
    assert.deepEqual([panels[0].capabilities.list[0].price, panels[0].capabilities.list[0].rows[0].price], ['', 'Included']);
    // Without capabilities, a panel still lists the plan's meters.
    assert.equal(view.build([], [multi], 'support', [], []).panels[0].capabilities, null);
});

const partial = (name) => {
    const hbs = Handlebars.create();
    // As in the portal: basePath is a helper, not page data (handlebarsHelpers.js).
    hbs.registerHelper('basePath', () => '/p');
    hbs.registerHelper('eq', (a, b) => a === b);
    hbs.registerHelper('or', (...args) => args.slice(0, -1).find(Boolean));
    hbs.registerHelper('json', (value) => JSON.stringify(value ?? null).replace(/</g, '\\u003c'));
    const file = path.join(__dirname, `../defaultContent/pages/api-landing/partials/${name}.hbs`);
    return (data) => hbs.compile(fs.readFileSync(file, 'utf8'))(data);
};

test('the Pricing section is one line and opens the dialog on the chosen plan', () => {
    const html = partial('agent-capability-offer')({ capabilityPricing: view.build(caps, plans, 'support', [], []) });
    assert.match(html, /Priced per capability use/);
    assert.match(html, /data-plan-pricing="pro">See plan pricing</);
    assert.doesNotMatch(html, /agent-pricing-price|<select/);
    const bare = partial('agent-capability-offer')({ capabilityPricing: view.build(caps, [], 'support', [], []) });
    assert.doesNotMatch(bare, /data-plan-pricing=/);
});

test('the plan pricing dialog has a tab and a panel per plan, and sections by meter', () => {
    const requests = { meterId: 'requests', name: 'Requests', text: 'Graduated pricing',
        tiers: { headers: ['Requests', 'Per request'], rows: [{ cells: ['1–10', '$0.05'] }] }, hint: 'Requests in each tier are charged at that tier\'s price.' };
    const multi = { ...plans[1], priceSections: [requests] };
    const one = [...caps, { id: 'm', name: 'Match', description: 'Matches orders', weight: 4, outcomes: [] }];
    const html = partial('agent-plan-pricing')({ planPricing: view.build(one, [plans[0], multi], 'support', [], [{ policyName: 'free' }]) });
    assert.match(html, /role="tab" id="apd-tab-free"[^>]*aria-selected="true"[^>]*>Free<\/button>/);
    assert.match(html, /role="tab" id="apd-tab-pro"[^>]*aria-selected="false" tabindex="-1"/);
    assert.match(html, /data-apd-panel="free">/);
    assert.match(html, /data-apd-panel="pro" hidden>/);
    assert.match(html, /<p class="apd-plan"><strong>Free<\/strong> · No charge<span class="apd-badge">Your plan<\/span><\/p>/);
    assert.match(html, /<p class="apd-plan"><strong>Pro<\/strong> · Billed monthly<\/p>/);
    assert.match(html, /apd-card-name">Requests<\/span>\s*<span class="apd-card-price">Graduated pricing<small>Requests in each tier/);
    assert.match(html, /<td>1–10<\/td><td>\$0\.05<\/td>/);
    // Outcomes under a label that says their prices are per use; not on a card without outcomes.
    assert.match(html, /<div class="apd-outcomes" role="table" aria-label="Outcomes of Convert document, price per outcome, base price included">/);
    assert.doesNotMatch(html, /apd-card-name">Match<\/span>[\s\S]{0,200}apd-outcomes-head/);
    assert.match(html, /apd-outcome-name" role="cell">To PDF<\/span>\s*<span class="apd-outcome-price" role="cell">\$0\.52</);
    assert.match(html, /apd-chevron" aria-hidden="true"><\/i>Convert document<\/span>\s*<span class="apd-card-price">\$0\.02<small>base price, included<\/small>/);
    assert.match(html, /apd-card-name">Match<\/span>\s*<span class="apd-card-price">\$0\.04<small>per use<\/small>/);
    // A capability without a base price has no price of its own: no "from".
    assert.match(html, /<\/i>Triage<\/span>\s*<\/summary>/);
    // Consumers see prices per use only: no weight, no "from" prices, no estimate.
    assert.doesNotMatch(html, /\bCU\b|\bfrom \d|data-apd-estimate|agent-metering\.js/i);
    assert.match(html, /Preview prices · nothing is billed for capability use yet/);
    assert.match(html, /data-apd-subscribe="pro">Subscribe to Pro</);
    assert.doesNotMatch(html, /No outcome reported/);
    assert.match(html, /Your plan/);
    assert.doesNotMatch(html, /Matches orders|Converts files/);
    // The publisher's words only ("charged" is fine in a meter's tier hint, which is not about capabilities).
    assert.doesNotMatch(html, /\b(task|report(?!ed)|result)s?\b/i);
    assert.match(html, /src="\/p\/technical-scripts\/agent-pricing\.js"/);
    // One plan: no tabs.
    const single = partial('agent-plan-pricing')({ planPricing: view.build(caps, [multi], 'support', [], []) });
    assert.doesNotMatch(single, /role="tablist"/);
    assert.equal(partial('agent-plan-pricing')({ planPricing: null }).trim(), '');
});

test('a capability with outcomes folds behind an arrow; descriptions get their own column', () => {
    const outcomes = (n, described) => Array.from({ length: n }, (_, i) => ({ id: `o${i}`, name: `Outcome ${i}`,
        description: described && i === 0 ? 'Returned as JSON' : '', weight: 1 }));
    const caps3 = [{ id: 'a', name: 'Alpha', outcomes: outcomes(7, true) }, { id: 'b', name: 'Beta', outcomes: outcomes(2, false) },
        { id: 'c', name: 'Gamma', weight: 2, outcomes: [] }];
    const built = view.build(caps3, [plans[1]], 'support', [], []);
    const [alpha, beta] = built.panels[0].capabilities.list;
    assert.deepEqual([built.panels[0].capabilities.open, alpha.described, beta.described], [true, true, false]);
    // Every outcome is listed: no "Show more".
    assert.equal(alpha.rows.length, 7);
    const html = partial('agent-plan-pricing')({ planPricing: built });
    assert.equal((html.match(/<details class="apd-card-fold" open>/g) || []).length, 2); // Gamma has no outcomes: no arrow
    assert.match(html, /<summary class="apd-card-head">\s*<span class="apd-card-name"><i class="bi bi-chevron-right apd-chevron" aria-hidden="true"><\/i>Alpha<\/span>/);
    assert.match(html, /apd-outcomes apd-outcomes--described"[\s\S]*?<span role="columnheader">Outcomes<\/span>\s*<span role="columnheader">Description<\/span>\s*<span role="columnheader">Per outcome<\/span>/);
    assert.match(html, /<span class="apd-outcome-name" role="cell">Outcome 0<\/span>\s*<span class="apd-outcome-desc" role="cell">Returned as JSON<\/span>/);
    // A card whose outcomes have no description has no Description column.
    assert.match(html, /<div class="apd-outcomes" role="table" aria-label="Outcomes of Beta[^"]*">\s*<div class="apd-outcomes-head" role="row">\s*<span role="columnheader">Outcomes<\/span>\s*<span role="columnheader">Per outcome<\/span>/);
    assert.doesNotMatch(html, /data-apd-more|Show \d+ more/);
    // More than three capabilities: the cards start folded.
    const four = [...caps3, { id: 'd', name: 'Delta', outcomes: outcomes(1, false) }];
    const folded = partial('agent-plan-pricing')({ planPricing: view.build(four, [plans[1]], 'support', [], []) });
    assert.equal((folded.match(/<details class="apd-card-fold">/g) || []).length, 3);
});
