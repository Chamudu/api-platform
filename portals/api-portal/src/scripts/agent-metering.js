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

// Shared by the Settings editor and the public agent page. These terms describe
// a preview. Saving the annotation does not provision a plan or a billing meter.
(function (root) {
  'use strict';
  const key = 'api-portal.wso2.com/agent-metering-v1';
  const reportFields = Object.freeze([
    Object.freeze({ field: 'Agent ID', eventKey: 'metadata.agentMetering.agentId' }),
    Object.freeze({ field: 'Capability ID', eventKey: 'metadata.agentMetering.capabilityId' }),
    Object.freeze({ field: 'Outcome ID', eventKey: 'metadata.agentMetering.outcomeId' }),
  ]);
  const fresh = () => ({ discoverable: false, capabilities: [] });
  const validText = (value, limit) => typeof value === 'string' && value.trim().length > 0
    && value.length <= limit && value.trim() === value;
  const validDescription = value => typeof value === 'string' && value.length <= 4096;
  // IDs are the values a report carries and a meter filters on, so they stay plain.
  const ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
  const toId = name => String(name || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 128).replace(/-+$/, '');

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

  const money = value => typeof value === 'string' && /^(0|[1-9]\d{0,11})(\.\d{1,8})?$/.test(value);

  function pricingProblem(rate) {
    if (typeof rate.currency !== 'string' || !/^[A-Z]{3}$/.test(rate.currency)) return 'Enter a three-letter currency code.';
    if (rate.model === undefined || rate.model === 'Per report') return money(rate.amount) ? '' : 'Enter a nonnegative decimal price.';
    if (!['Volume', 'Graduated'].includes(rate.model)) return 'Choose a supported rate model.';
    if (!Array.isArray(rate.tiers) || !rate.tiers.length || rate.tiers.length > 100) return 'Define between one and 100 price tiers.';
    let previous = 0;
    for (const [i, tier] of rate.tiers.entries()) {
      if (!tier || !money(tier.amount)) return 'Enter a nonnegative price for every tier.';
      if (i === rate.tiers.length - 1) {
        if (tier.upTo !== '') return 'Leave the final tier open-ended.';
      } else if (typeof tier.upTo !== 'string' || !/^[1-9]\d{0,8}$/.test(tier.upTo) || Number(tier.upTo) <= previous) {
        return 'Use increasing whole report counts as tier boundaries.';
      }
      previous = Number(tier.upTo);
    }
    return '';
  }

  // A report count must be scoped to an agent and a capability. A price for a
  // particular outcome needs the outcome field as well. Meter labels can vary.
  function meterFields(meter, outcomeId) {
    if (meter?.type !== 'REQUEST_COUNT' || !Array.isArray(meter.filterFields)) return null;
    const required = outcomeId ? reportFields : reportFields.slice(0, 2);
    const matches = required.map(({ eventKey }) => meter.filterFields.find(field => field.eventKey === eventKey));
    return matches.every(Boolean) ? matches : null;
  }

  function validate(offer) {
    if (!offer || typeof offer.discoverable !== 'boolean') return 'Invalid offer visibility.';
    const problem = checkEntries(offer.capabilities, 'capability', 100);
    if (problem) return problem;
    for (const cap of offer.capabilities) {
      const outcomeProblem = checkEntries(cap.outcomes, 'outcome', 100);
      if (outcomeProblem) return cap.name + ': ' + outcomeProblem;
      if (!Array.isArray(cap.rates) || cap.rates.length > 100) return 'Use up to 100 meter prices per capability.';
      const plans = new Map();
      for (const rate of cap.rates) {
        if (!rate || !validText(rate.plan, 256) || !validText(rate.meter, 256)) return 'Select a plan and name each meter.';
        // Older previews have only a display label. Keep them readable until a
        // publisher explicitly selects a meter from Settings.
        if (rate.meterId !== undefined && !validText(rate.meterId, 256)) return 'Select a valid meter.';
        if (rate.outcome !== '' && !cap.outcomes.some(o => o.id === rate.outcome)) return 'Select an existing outcome for each outcome meter.';
        const priceError = pricingProblem(rate);
        if (priceError) return priceError;
        const covered = plans.get(rate.plan) || new Set();
        if (covered.has('') || covered.has(rate.outcome) || (rate.outcome === '' && covered.size)) {
          return 'A plan can price all reports or individual outcomes. Each report must match at most one meter price.';
        }
        covered.add(rate.outcome);
        plans.set(rate.plan, covered);
      }
    }
    return '';
  }

  function read(annotations) {
    if (!annotations || !Object.hasOwn(annotations, key)) return fresh();
    try {
      const offer = JSON.parse(annotations[key]);
      return validate(offer) ? null : offer;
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

  function publicCapabilities(annotations) {
    const offer = read(annotations);
    return offer && offer.discoverable ? offer.capabilities : [];
  }

  const api = {
    key, read, write, validate, publicCapabilities, meterFields, reportFields, toId,
    validAmount: money, priceProblem: pricingProblem,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.agentMetering = api;
})(typeof window === 'undefined' ? null : window);