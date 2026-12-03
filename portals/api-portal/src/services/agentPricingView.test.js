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
const perUnit = (unitAmount) => ({ meterId: 'agent-units', filters: [], pricingModel: 'PER_UNIT', unitAmount, unitQuantity: 1 });
const plans = [
    { id: 'free', displayName: 'Free', pricing: null },
    { id: 'pro', displayName: 'Pro', pricing: usage([perUnit('0.01')]) },
    { id: 'grad', displayName: 'Grad', pricing: usage([{ meterId: 'agent-units', filters: [], pricingModel: 'GRADUATED',
        tiers: [{ upTo: 1000, unitAmount: '0', flatAmount: null }, { upTo: null, unitAmount: '0.01', flatAmount: null }] }]) },
];
const caps = [
    { id: 'convert', name: 'Convert document', description: 'Converts files', units: 2, outcomes: [
        { id: 'pdf', name: 'To PDF', description: '', units: 50 },
        { id: 'json', name: 'To JSON', description: '', units: 4 },
    ] },
    { id: 'triage', name: 'Triage', description: '', outcomes: [{ id: 'done', name: 'Done', description: '', units: 3 }] },
];
const find = (prices, plan) => prices.find((p) => p.plan === plan);

test('opens on the first plan that prices agent units, or on the caller\'s own plan', () => {
    assert.deepEqual(view.build(caps, plans, 'support', [], []).plans.map((p) => [p.id, p.selected]),
        [['free', false], ['pro', true], ['grad', false]]);
    const mine = view.build(caps, plans, 'support', [], [{ policyName: 'grad' }]);
    assert.equal(mine.plans.find((p) => p.selected).id, 'grad');
    assert.equal(mine.plans.find((p) => p.id === 'grad').current, true);
});

test('each row is the full price of one use: "No outcome reported", then outcomes with the capability units', () => {
    const { capabilities } = view.build(caps, plans, 'support', [], []);
    const [convert, triage] = capabilities;
    assert.deepEqual(convert.rows.map((r) => [r.name, r.units]), [['No outcome reported', '2'], ['To PDF', '52'], ['To JSON', '6']]);
    const [none, pdf] = convert.rows;
    assert.equal(find(none.prices, 'pro').text, '0.02 USD');
    assert.deepEqual([find(pdf.prices, 'pro').text, find(pdf.prices, 'pro').note], ['0.52 USD', '']);
    assert.deepEqual([find(pdf.prices, 'free').text, find(pdf.prices, 'free').note], ['Included', '']);
    assert.deepEqual([find(pdf.prices, 'grad').text, find(pdf.prices, 'grad').note], ['0.00–0.52 USD', 'by usage tier']);
    assert.equal(find(convert.head, 'pro').text, 'from 0.02 USD');
    assert.equal(find(convert.head, 'free').text, 'Included');
    // No units of its own: only its outcomes; one outcome needs no "from".
    assert.deepEqual(triage.rows.map((r) => [r.name, r.units]), [['Done', '3']]);
    assert.equal(find(triage.head, 'pro').text, '0.03 USD');
});

test('a capability with units and no outcomes is one line', () => {
    const one = [{ id: 'm', name: 'Match', units: 4, outcomes: [] }];
    const [match] = view.build(one, plans, 's', [], []).capabilities;
    assert.deepEqual([match.rows.length, match.units, find(match.head, 'pro').text], [0, '4', '0.04 USD']);
});

test('plan cards get the cheapest use, or say capabilities are included', () => {
    const { cardLines } = view.build(caps, plans, 'support', [], []);
    assert.deepEqual(cardLines, { free: 'Capabilities included', pro: 'From 0.02 USD per use', grad: 'From 0.00 USD per use' });
    assert.deepEqual(view.build([], plans, 'support', [], []).cardLines, {});
});

test('the Pricing partial shows the chosen plan in the plan bar and hides the others', () => {
    const hbs = Handlebars.create();
    // As in the portal: basePath is a helper, not page data (handlebarsHelpers.js).
    hbs.registerHelper('basePath', () => '/p');
    const file = path.join(__dirname, '../defaultContent/pages/api-landing/partials/agent-capability-offer.hbs');
    const render = (data) => hbs.compile(fs.readFileSync(file, 'utf8'))(data);
    const one = [...caps, { id: 'm', name: 'Match', description: 'Matches orders', units: 4, outcomes: [] }];
    const html = render({ capabilityPricing: view.build(one, plans, 'support', [], [{ policyName: 'free' }]) });
    assert.match(html, /<option value="free" selected>Free \(your plan\)<\/option>/);
    assert.match(html, /data-plan="free">\s*<span class="agent-pricing-current">/);
    assert.match(html, /href="#subscriptionCard-pro" data-plan-card="pro">Subscribe to Pro</);
    assert.match(html, /<span>Capability \/ outcome<\/span>\s*<span>CU<\/span>\s*<span>Price<\/span>/);
    assert.match(html, /agent-pricing-outcome-name">No outcome reported</);
    assert.match(html, /<span class="visually-hidden">Capability units: <\/span>52<\/span>/);
    assert.match(html, /<span data-plan="pro" hidden>0\.52 USD<\/span>/);
    assert.match(html, /<span data-plan="pro" hidden>from 0\.02 USD<\/span>/);
    assert.match(html, /<div class="agent-pricing-cap agent-pricing-cap--single">[\s\S]*?Match[\s\S]*?Capability units: <\/span>4/);
    // A capability's description is not shown: its name says what it is.
    assert.doesNotMatch(html, /Matches orders|Converts files/);
    assert.doesNotMatch(html, /\b(task|report(?!ed)|result|charged)s?\b/i); // the publisher's words only
    assert.doesNotMatch(html, /agent-pricing-code/); // no IDs for consumers
    assert.match(html, /href="\/p\/technical-styles\/agent-pricing\.css"/);
    assert.match(html, /src="\/p\/technical-scripts\/agent-pricing\.js"/);
    // Without plans: units only, no plan bar and no prices.
    const bare = render({ capabilityPricing: view.build(caps, [], 'support', [], []) });
    assert.doesNotMatch(bare, /agent-pricing-bar"|agent-pricing-price|<span>Price<\/span>/);
    assert.match(bare, /agent-pricing-card agent-pricing-card--units/);
    assert.match(bare, /Capability units: <\/span>52/);
});
