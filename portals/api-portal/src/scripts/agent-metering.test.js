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
const assert = require('node:assert');
const m = require('./agent-metering');

const offer = (capabilities, discoverable = true) => ({ discoverable, capabilities });
const outcome = (extra = {}) => ({ id: 'resolved', name: 'Resolved', description: '', units: 50, ...extra });
const cap = (extra = {}) => ({ id: 'refund', name: 'Refund', description: '', outcomes: [outcome()], ...extra });
const annotations = (value) => ({ [m.key]: JSON.stringify(value) });

test('validate: units are whole numbers from 1 to 1,000,000; a capability\'s own units are optional', () => {
    assert.equal(m.validate(offer([cap()])), '');
    assert.equal(m.validate(offer([cap({ units: 2 })])), '');
    assert.equal(m.validate(offer([cap({ outcomes: [outcome({ units: 1000000 })] })])), '');
    assert.match(m.validate(offer([cap({ outcomes: [outcome({ units: 1000001 })] })])), /1 to 1,000,000/);
    assert.match(m.validate(offer([cap({ outcomes: [outcome({ units: '5' })] })])), /whole number of units/);
    assert.match(m.validate(offer([cap({ units: 0 })])), /every report/);
    assert.match(m.validate(offer([cap({ outcomes: [outcome({ units: undefined })] })])), /give the outcome/);
    // While editing, an outcome may still lack units.
    assert.equal(m.validate(offer([cap({ outcomes: [outcome({ units: undefined })] })]), { partial: true }), '');
});

test('validate: a capability needs units per report or an outcome, but loading still accepts one with neither', () => {
    assert.equal(m.validate(offer([cap({ units: 3, outcomes: [] })])), '');
    assert.equal(m.validate(offer([cap()])), '');
    assert.equal(m.validate(offer([cap({ outcomes: [] })])), 'Refund: set units per report or add an outcome.');
    assert.equal(m.validate(offer([cap({ outcomes: [] })]), { partial: true }), '');
    const stored = m.read(annotations(offer([cap({ outcomes: [] })])));
    assert.equal(stored.capabilities.length, 1);
    assert.throws(() => m.write({ metadata: {} }, stored), /set units per report or add an outcome/);
});

test('read: drops money prices saved before units; write refuses an incomplete rate card', () => {
    const old = offer([cap({ rates: [{ plan: 'gold', amount: '0.25' }], outcomes: [outcome({ units: undefined })] })]);
    const read = m.read(annotations(old));
    assert.equal(read.capabilities[0].rates, undefined);
    assert.throws(() => m.write({ metadata: {} }, read), /give the outcome/);
    read.capabilities[0].outcomes[0].units = 5;
    const doc = { metadata: {} };
    m.write(doc, read);
    assert.deepEqual(JSON.parse(doc.metadata.annotations[m.key]).capabilities[0].outcomes[0].units, 5);
    assert.equal(m.read({ [m.key]: '{nope' }), null);
});

test('unitsMeterState: ready, missing, or its ID taken by another meter', () => {
    assert.equal(m.unitsMeterState([]), 'missing');
    assert.equal(m.unitsMeterState([{ ...m.UNITS_METER }]), 'ready');
    assert.equal(m.unitsMeterState([{ id: 'agent-units', type: 'REQUEST_COUNT', typeKey: null }]), 'conflict');
});

const usage = (prices, currency = 'USD') => ({ pricingType: 'USAGE_BASED', currency, billingPeriod: 'MONTH', prices });
const perUnit = (unitAmount, extra = {}) => ({ meterId: 'agent-units', filters: [], pricingModel: 'PER_UNIT', unitAmount, unitQuantity: 1, ...extra });
const dims = { agentId: 'support', capabilityId: 'refund', outcomeId: 'resolved' };

test('planPrice: free, flat, no matching price, and the price whose filters match', () => {
    assert.deepEqual(m.planPrice(null, dims), { kind: 'free' });
    assert.deepEqual(m.planPrice({ pricingType: 'FLAT_RATE', currency: 'USD', flatAmount: '10' }, dims), { kind: 'flat' });
    assert.deepEqual(m.planPrice(usage([{ ...perUnit('1'), meterId: 'requests' }]), dims), { kind: 'none' });

    const general = perUnit('0.01', { filters: [{ field: 'Capability ID', operator: 'NOT_EQUALS', values: ['refund'] }] });
    const refunds = perUnit('0.02', { filters: [{ field: 'Capability ID', operator: 'EQUALS', values: ['refund'] }] });
    assert.equal(m.planPrice(usage([general, refunds]), dims).price, refunds);
    assert.equal(m.planPrice(usage([general, refunds]), { ...dims, capabilityId: 'faq' }).price, general);
    // A report without an outcome matches no filter on Outcome ID, not even an exclusion.
    const notEscalated = perUnit('0.03', { filters: [{ field: 'Outcome ID', operator: 'NOT_IN', values: ['escalated'] }] });
    assert.equal(m.planPrice(usage([notEscalated]), dims).price, notEscalated);
    assert.equal(m.planPrice(usage([notEscalated]), { agentId: 'support', capabilityId: 'refund' }).kind, 'none');
    // Field names match case-insensitively; another agent's price does not apply.
    const otherAgent = perUnit('0.04', { filters: [{ field: 'agent id', operator: 'IN', values: ['sales'] }] });
    assert.equal(m.planPrice(usage([otherAgent]), dims).kind, 'none');
});

test('featureCharge: exact decimals for per-unit, unit packages and tiers', () => {
    assert.deepEqual(m.featureCharge(perUnit('0.01'), 50), { model: 'PER_UNIT', amount: '0.50' });
    assert.deepEqual(m.featureCharge(perUnit('0.000001'), 3), { model: 'PER_UNIT', amount: '0.000003' });
    // 0.50 per 1,000 units: 50 units cost 0.025.
    assert.deepEqual(m.featureCharge(perUnit('0.50', { unitQuantity: 1000 }), 50), { model: 'PER_UNIT', amount: '0.025' });
    // 1 per 3 units, rounded half up at 12 decimal places.
    assert.equal(m.featureCharge(perUnit('1', { unitQuantity: 3 }), 1).amount, '0.333333333333');
    const graduated = { meterId: 'agent-units', filters: [], pricingModel: 'GRADUATED', tiers: [
        { upTo: 1000, unitAmount: '0', flatAmount: null },
        { upTo: null, unitAmount: '0.01', flatAmount: '5' },
    ] };
    assert.deepEqual(m.featureCharge(graduated, 50), { model: 'GRADUATED', tiers: [
        { upTo: 1000, amount: '0.00', flatAmount: null },
        { upTo: null, amount: '0.50', flatAmount: '5' },
    ] });
    assert.equal(m.featureCharge(perUnit('1'), 0), null);
});

test('chargeSummary: the text the editor and the agent page show', () => {
    assert.deepEqual(m.chargeSummary(usage([perUnit('0.01')]), dims, 50), ['0.50 USD']);
    assert.deepEqual(m.chargeSummary(null, dims, 50), ['Included (free plan)']);
    assert.deepEqual(m.chargeSummary({ pricingType: 'FLAT_RATE' }, dims, 50), ['Included in the plan fee']);
    assert.deepEqual(m.chargeSummary(usage([]), dims, 50), ['Not charged on this plan']);
    assert.deepEqual(m.chargeSummary(usage([perUnit('0.01')]), dims, undefined), ['—']);
    const volume = { meterId: 'agent-units', filters: [], pricingModel: 'VOLUME', tiers: [
        { upTo: 1000, unitAmount: '0.02', flatAmount: null },
        { upTo: 5000, unitAmount: '0.01', flatAmount: null },
        { upTo: null, unitAmount: null, flatAmount: '40' },
    ] };
    assert.deepEqual(m.chargeSummary(usage([volume], 'EUR'), dims, 50), [
        'Volume',
        'up to 1,000 units: 1.00 EUR',
        '1,001–5,000 units: 0.50 EUR',
        'above 5,000 units: + 40 EUR for the tier',
    ]);
});

test('planUnitSummary: a plan\'s price per unit for this agent, as its column heading shows it', () => {
    assert.deepEqual(m.planUnitSummary(null, 'support'), ['Free plan']);
    assert.deepEqual(m.planUnitSummary({ pricingType: 'FLAT_RATE', currency: 'USD', billingPeriod: 'YEAR', flatAmount: '100' }, 'support'),
        ['100.00 USD per year', 'Features included']);
    assert.deepEqual(m.planUnitSummary(usage([perUnit('0.01')]), 'support'), ['0.01 USD per unit', 'Billed every month']);
    assert.deepEqual(m.planUnitSummary(usage([perUnit('0.50', { unitQuantity: 1000 })]), 'support'), ['0.50 USD per 1,000 units', 'Billed every month']);
    const graduated = { meterId: 'agent-units', filters: [], pricingModel: 'GRADUATED', tiers: [
        { upTo: 1000, unitAmount: '0', flatAmount: null },
        { upTo: null, unitAmount: '0.01', flatAmount: null },
    ] };
    assert.deepEqual(m.planUnitSummary(usage([graduated]), 'support'),
        ['Graduated', 'up to 1,000 units: free', 'above 1,000 units: 0.01 USD per unit', 'Billed every month']);
    // A price filtered to another agent does not apply; two that apply depend on the feature.
    const sales = perUnit('0.05', { filters: [{ field: 'Agent ID', operator: 'EQUALS', values: ['sales'] }] });
    assert.deepEqual(m.planUnitSummary(usage([sales]), 'support'), ['No price for agent units']);
    assert.deepEqual(m.planUnitSummary(usage([sales, perUnit('0.01', { filters: [{ field: 'Agent ID', operator: 'NOT_EQUALS', values: ['sales'] }] })]), 'support'),
        ['0.01 USD per unit', 'Billed every month']);
    const refunds = perUnit('0.02', { filters: [{ field: 'Capability ID', operator: 'EQUALS', values: ['refund'] }] });
    const others = perUnit('0.01', { filters: [{ field: 'Capability ID', operator: 'NOT_EQUALS', values: ['refund'] }] });
    assert.deepEqual(m.planUnitSummary(usage([refunds, others]), 'support'),
        ['Price per unit depends on the capability or outcome', 'Billed every month']);
    assert.deepEqual(m.planUnitSummary(usage([{ ...perUnit('1'), meterId: 'requests' }]), 'support'), ['No price for agent units']);
});

test('UNITS meters: their own type, labels and fixed key; TOKENS unchanged', () => {
    const labels = require('../utils/meterLabels');
    const { validateMeter } = require('../services/billing/meterValidation');
    assert.equal(m.UNITS_METER.type, 'UNITS');
    assert.equal(labels.meterTypeLabel('UNITS'), 'Units');
    assert.equal(labels.meterUnit({ type: 'UNITS', type_key: m.UNITS_METER.typeKey }), 'unit');
    // Tokens stay tokens, whatever key they add up.
    assert.equal(labels.meterTypeLabel('TOKENS'), 'Tokens');
    assert.equal(labels.meterUnit({ type: 'TOKENS', type_key: m.UNITS_METER.typeKey }), 'token');
    assert.equal(labels.meterUnit({ type: 'REQUEST_COUNT' }), 'request');

    const fields = m.UNITS_METER.filterFields;
    assert.equal(validateMeter({ displayName: 'Agent units', type: 'UNITS', filterFields: fields }, { create: true }).typeKey,
        'metadata.agentMetering.units');
    assert.throws(() => validateMeter({ displayName: 'x', type: 'UNITS', typeKey: 'metadata.aiTokenUsage.totalTokens', filterFields: [] }, { create: true }),
        /A UNITS meter adds up metadata\.agentMetering\.units/);
    assert.equal(validateMeter({ displayName: 't', type: 'TOKENS', typeKey: 'metadata.aiTokenUsage.totalTokens', filterFields: [] }, { create: true }).typeKey,
        'metadata.aiTokenUsage.totalTokens');
    assert.throws(() => validateMeter({ displayName: 't', type: 'TOKENS', filterFields: [] }, { create: true }), /A TOKENS meter needs a typeKey/);

    assert.equal(m.unitsMeterState([{ ...m.UNITS_METER }]), 'ready');
    assert.equal(m.unitsMeterState([{ id: 'agent-units', type: 'TOKENS', typeKey: m.UNITS_METER.typeKey }]), 'conflict');
});

test('Moesif: a UNITS meter adds up the agent units of each call; TOKENS and REQUEST_COUNT unchanged', () => {
    const catalog = require('../billing/connectors/moesif/catalog');
    const sumOf = (meter) => JSON.stringify(catalog.meterQuery(catalog.priceMeter(meter, []))).match(/"sum":\{[^}]*\}/)[0];
    const fields = [];
    assert.equal(sumOf({ handle: 'agent-units', type: 'UNITS', type_key: 'metadata.agentMetering.units', filter_fields: fields }),
        '"sum":{"field":"metadata.agentMetering.units","missing":0}');
    assert.equal(sumOf({ handle: 't', type: 'TOKENS', type_key: 'metadata.aiTokenUsage.totalTokens', filter_fields: fields }),
        '"sum":{"field":"metadata.aiTokenUsage.totalTokens","missing":0}');
    assert.equal(sumOf({ handle: 'r', type: 'REQUEST_COUNT', type_key: null, filter_fields: fields }), '"sum":{"field":"weight","missing":1}');
});

test('any Units meter counts agent units, whatever its ID', () => {
    const mine = { id: 'agent-capability-meter', type: 'UNITS', typeKey: m.UNITS_METER.typeKey };
    assert.deepEqual(m.unitsMeterIds([mine, { id: 'requests', type: 'REQUEST_COUNT' }]), ['agent-capability-meter']);
    assert.deepEqual(m.unitsMeterIds([{ handle: 'u2', type: 'UNITS' }]), ['u2']); // database rows use handle
    assert.equal(m.unitsMeterState([mine]), 'ready');
    assert.equal(m.unitsMeterState([{ id: 'agent-units', type: 'TOKENS' }, mine]), 'ready');
    const pricing = usage([{ ...perUnit('0.15', { unitQuantity: 2 }), meterId: 'agent-capability-meter' }]);
    assert.equal(m.planPrice(pricing, dims).kind, 'none'); // without the org's meters, only agent-units is known
    assert.equal(m.planPrice(pricing, dims, ['agent-capability-meter']).kind, 'usage');
    assert.deepEqual(m.chargeSummary(pricing, dims, 50, ['agent-capability-meter']), ['3.75 USD']);
    assert.deepEqual(m.planUnitSummary(pricing, 'support', ['agent-capability-meter']), ['0.15 USD per 2 units', 'Billed every month']);
});

test('inlineCharge: one short line of what a report costs on each offered plan', () => {
    const plans = [
        { name: 'Pro', pricing: usage([perUnit('0.01')]) },
        { name: 'Grad', pricing: usage([{ meterId: 'agent-units', filters: [], pricingModel: 'GRADUATED',
            tiers: [{ upTo: 1000, unitAmount: '0', flatAmount: null }, { upTo: null, unitAmount: '0.01', flatAmount: null }] }]) },
        { name: 'Flat', pricing: { pricingType: 'FLAT_RATE', currency: 'USD', flatAmount: '10', prices: [] } },
        { name: 'Free', pricing: null },
        { name: 'Requests', pricing: usage([{ ...perUnit('1'), meterId: 'requests' }]) },
    ];
    assert.equal(m.inlineCharge(plans, dims, 50),
        '= 0.50 USD on Pro · 0.00–0.50 USD on Grad, by usage tier · not charged on Requests');
    assert.equal(m.inlineCharge([plans[0]], dims, 1), '= 0.01 USD on Pro');
    assert.equal(m.inlineCharge(plans.slice(2, 4), dims, 5), '');
    assert.equal(m.inlineCharge(plans, dims, undefined), '');
    assert.equal(m.inlineCharge(plans, dims, '2.5'), '');
    assert.equal(m.inlineCharge([], dims, 5), '');
});

test('reportUnits: an outcome report adds the capability units per report', () => {
    const cap = { units: 1, outcomes: [] };
    assert.equal(m.reportUnits(cap, { units: 2 }), 3);
    assert.equal(m.reportUnits({ outcomes: [] }, { units: 2 }), 2); // no units of its own
    assert.equal(m.reportUnits(cap), 1); // a report without an outcome
    assert.equal(m.reportUnits(cap, { units: '2.5' }), '2.5'); // invalid units stay visible as invalid
    assert.equal(m.reportUnits({ units: 'x' }, { units: 4 }), 4);
});
