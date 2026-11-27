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
        ['100 USD per year', 'Features included']);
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

test('meter labels: a meter that adds up agent units reads as Units, priced per unit', () => {
    const labels = require('../utils/meterLabels');
    const units = { type: 'TOKENS', type_key: m.UNITS_METER.typeKey };
    assert.equal(labels.meterUnit(units), 'unit');
    assert.equal(labels.meterUnit({ type: 'TOKENS', typeKey: m.UNITS_METER.typeKey }), 'unit');
    assert.equal(labels.meterTypeLabel('TOKENS', units), 'Units');
    // Other meters are unchanged.
    assert.equal(labels.meterUnit({ type: 'TOKENS', type_key: 'metadata.aiTokenUsage.totalTokens' }), 'token');
    assert.equal(labels.meterUnit({ type: 'REQUEST_COUNT' }), 'request');
    assert.equal(labels.meterUnit(null), 'request');
    assert.equal(labels.meterTypeLabel('TOKENS'), 'Tokens');
    assert.equal(labels.meterTypeLabel('REQUEST_COUNT', { type: 'REQUEST_COUNT' }), 'Requests');
});
