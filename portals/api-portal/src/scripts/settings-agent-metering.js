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

// The agent wizard's Pricing step: the agent's rate card. Each capability has its outcomes, and each
// reported feature (every report of a capability, or one outcome) a number of units. Money comes
// from the plans: a usage plan prices the organization's "Agent units" meter, and the table at the
// end shows what each feature costs on each plan this agent offers.
// State lives here, not in the DOM, so Back/Next and re-rendering keep it.
(function () {
  'use strict';
  const root = document.getElementById('ag-metering');
  if (!root || !window.agentMetering) return;
  const container = root.querySelector('#ag-capabilities');
  const status = root.querySelector('#ag-offer-status');
  const publish = root.querySelector('#ag-show-offer');
  const add = root.querySelector('#ag-add-capability');
  const meterLine = root.querySelector('#ag-units-meter');
  const chargesBox = root.querySelector('#ag-plan-charges');
  const { read, write, validate, toId, validUnits, UNITS_METER, unitsMeterIds, unitsMeterState, chargeSummary, planUnitSummary } = window.agentMetering;
  let meters = [];
  try { meters = JSON.parse(document.getElementById('ag-meters-data')?.textContent || '[]') || []; } catch { meters = []; }
  let offer;
  let orgPlans = []; // every plan in the organization
  let plans = []; // the plans this agent offers (Details → Subscription plans), in that order
  let savedIds;
  let autoIds; // new capabilities and outcomes whose ID still follows their name

  function node(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }
  function action(parent, label, fn) {
    const b = node('button', 'cfg-btn-secondary cfg-btn-sm', label);
    b.type = 'button';
    b.addEventListener('click', fn);
    parent.append(b);
    return b;
  }
  function field(parent, label, item, key) {
    const wrap = node('label', 'cfg-form-group', label);
    const input = node('input', 'cfg-form-input');
    input.value = item[key] ?? '';
    input.addEventListener('input', () => {
      item[key] = input.value.trim();
      status.textContent = '';
    });
    wrap.append(input);
    parent.append(wrap);
    return input;
  }
  // Units: a whole number is stored as a number; anything else is kept as typed, so validation names it.
  function unitsField(parent, label, item, { optional }) {
    const wrap = node('label', 'cfg-form-group ag-units-field', label);
    const input = node('input', 'cfg-form-input');
    input.inputMode = 'numeric';
    input.placeholder = optional ? 'None' : 'Units';
    input.value = item.units ?? '';
    const sync = () => input.setAttribute('aria-invalid', String(item.units !== undefined && !validUnits(item.units)));
    input.addEventListener('input', () => {
      const value = input.value.trim();
      if (!value) delete item.units;
      else item.units = /^\d{1,7}$/.test(value) ? Number(value) : value;
      sync();
      status.textContent = '';
      renderCharges();
    });
    sync();
    wrap.append(input);
    parent.append(wrap);
    return input;
  }
  function group(parent, title) {
    const box = node('fieldset', 'ag-offer-group');
    box.append(node('legend', '', title));
    parent.append(box);
    return box;
  }
  function appendEntry(array, values, selector) {
    array.push(values);
    render();
    container.querySelector(selector)?.focus();
  }

  // ── The organization's "Agent units" meter ──────────────────────────────
  function renderMeter() {
    if (!meterLine) return;
    meterLine.replaceChildren();
    const state = unitsMeterState(meters);
    if (state === 'ready') {
      const names = meters.filter(m => m.type === UNITS_METER.type).map(m => '“' + (m.displayName || m.id) + '”');
      meterLine.append(node('span', '', 'Units are counted on the ' + names.join(', ') + (names.length > 1 ? ' meters' : ' meter') + '. '
        + 'Price ' + (names.length > 1 ? 'one' : 'it') + ' in a usage plan (Settings → Subscription Plans) to charge for this agent’s features.'));
      return;
    }
    if (state === 'conflict') {
      meterLine.append(node('span', 'ag-units-meter-problem', 'This organization has no Units meter, and the ID “' + UNITS_METER.id
        + '” is taken by another meter. Create a meter of type Units in Settings → Meters.'));
      return;
    }
    meterLine.append(node('span', '', 'Plans price agent units on an “' + UNITS_METER.displayName
      + '” meter, which this organization doesn’t have yet. '));
    const create = action(meterLine, 'Create the meter', async () => {
      create.disabled = true;
      create.textContent = 'Creating…';
      try {
        const res = await fetch(window.apiPortalApi.root('/meters'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.apiPortalApi.csrfToken() },
          body: JSON.stringify({ id: UNITS_METER.id, displayName: UNITS_METER.displayName, description: UNITS_METER.description,
            type: UNITS_METER.type, typeKey: UNITS_METER.typeKey, filterFields: UNITS_METER.filterFields }),
        });
        if (res.ok) {
          meters = meters.concat([{ ...UNITS_METER }]);
          renderMeter();
          return;
        }
        const err = await res.json().catch(() => ({}));
        status.textContent = 'The meter could not be created: ' + (err.message || err.description || res.statusText);
      } catch {
        status.textContent = 'The portal could not be reached. Check your connection and try again.';
      }
      create.disabled = false;
      create.textContent = 'Create the meter';
    });
  }

  // ── What each feature costs on each plan ────────────────────────────────
  const count = n => Number(n).toLocaleString('en-US');

  function renderCharges() {
    if (!chargesBox) return;
    chargesBox.replaceChildren();
    if (!offer || !offer.capabilities.length) return;
    chargesBox.append(node('h4', 'ag-charges-title', 'How plans charge this agent'));
    if (!plans.length) {
      chargesBox.append(node('p', 'cfg-form-card-desc',
        'Add subscription plans in Details → Subscription plans (needs an A2A or REST interface) to see what each feature costs.'));
      return;
    }
    const hint = node('p', 'cfg-field-hint ag-charges-hint',
      'The price of one report of each feature: its units times the plan’s price per unit. Plans are set up in Settings → Subscription Plans.');
    hint.id = 'ag-charges-hint';
    chargesBox.append(hint);
    const agentId = document.getElementById('ag-handle')?.value.trim() || '';
    const rows = [];
    offer.capabilities.forEach(cap => {
      if (cap.units !== undefined) rows.push({ label: cap.name || cap.id, sub: 'every report', units: cap.units, dims: { agentId, capabilityId: cap.id } });
      cap.outcomes.forEach(o => rows.push({ label: (cap.name || cap.id) + ' · ' + (o.name || o.id), sub: o.id, units: o.units,
        dims: { agentId, capabilityId: cap.id, outcomeId: o.id } }));
    });
    if (!rows.length) {
      chargesBox.append(node('p', 'cfg-form-card-desc', 'Give a capability or an outcome units to see its price.'));
      return;
    }
    const wrap = node('div', 'ag-price-grid-wrap');
    const table = node('table', 'ag-price-grid');
    table.setAttribute('aria-label', 'What each feature costs on each plan');
    table.setAttribute('aria-describedby', hint.id);
    // Each plan's heading carries its price per unit, so the cells below read as units × that price.
    const head = table.createTHead().insertRow();
    ['Feature', 'Units'].forEach(text => {
      const th = node('th', '', text);
      th.scope = 'col';
      head.append(th);
    });
    plans.forEach(plan => {
      const th = node('th', '', plan.displayName || plan.planName);
      th.scope = 'col';
      (plan.missing ? [] : planUnitSummary(plan.pricing, agentId, unitsMeterIds(meters)))
        .forEach(line => th.append(node('div', 'ag-charge-unit', line)));
      head.append(th);
    });
    const body = table.createTBody();
    rows.forEach(row => {
      const tr = body.insertRow();
      const th = node('th', '', row.label);
      th.scope = 'row';
      if (row.sub) th.append(node('code', '', row.sub));
      tr.append(th);
      tr.insertCell().textContent = validUnits(row.units) ? count(row.units) : '—';
      plans.forEach(plan => {
        const td = tr.insertCell();
        // A tiered price lists its model, then a line per tier.
        const lines = plan.missing ? ['Plan not found'] : chargeSummary(plan.pricing, row.dims, row.units, unitsMeterIds(meters));
        lines.forEach((line, i) => td.append(node('div', lines.length > 1 && !i ? 'ag-charge-line ag-charge-model' : 'ag-charge-line', line)));
      });
    });
    wrap.append(table);
    chargesBox.append(wrap);
    renderFilterValues(agentId);
  }

  // The values a plan's price filters use to price this agent, or one of its capabilities or
  // outcomes, differently. A plan with no filters prices every agent's units alike.
  function renderFilterValues(agentId) {
    const box = node('details', 'ag-filter-values');
    box.append(node('summary', '', 'Price this agent differently in a plan'));
    box.append(node('p', 'cfg-field-hint', 'A plan price on the “' + UNITS_METER.displayName + '” meter needs no filters: it then prices every agent’s units the same. '
      + 'To charge a different price per unit for this agent, a capability or an outcome, add a separate price with one of these filters. '
      + 'Prices in one plan can’t overlap, so the general price then needs the opposite filter (for example Capability ID does not equal …).'));
    const list = node('dl', 'ag-filter-list');
    const entry = (fieldName, values) => {
      list.append(node('dt', '', fieldName));
      const dd = node('dd');
      values.forEach(v => dd.append(node('code', '', v)));
      list.append(dd);
    };
    entry('Agent ID', [agentId || 'the agent handle (Details)']);
    const caps = offer.capabilities.filter(c => c.id);
    if (caps.length) entry('Capability ID', caps.map(c => c.id));
    const outcomes = [...new Set(caps.flatMap(c => c.outcomes.filter(o => o.id).map(o => o.id)))];
    if (outcomes.length) entry('Outcome ID', outcomes);
    box.append(list);
    chargesBox.append(box);
  }

  // ── Capabilities and outcomes ──────────────────────────────────────────
  function renderOutcomes(box, cap, ci) {
    const section = group(box, 'Reported outcomes');
    if (!cap.outcomes.length) {
      section.append(node('p', 'cfg-form-card-desc', 'No outcomes. Give the capability units per report to charge for every report.'));
    }
    cap.outcomes.forEach((outcome, oi) => {
      const line = node('div', 'ag-outcome-row');
      section.append(line);
      const name = field(line, 'Outcome name', outcome, 'name');
      name.id = 'ag-outcome-' + ci + '-' + oi;
      name.addEventListener('change', renderCharges);
      const id = field(line, 'Outcome ID', outcome, 'id');
      id.readOnly = savedIds.has(outcome);
      // A new outcome's ID follows its name until the ID is typed in.
      id.addEventListener('input', () => autoIds.delete(outcome));
      id.addEventListener('change', renderCharges);
      name.addEventListener('input', () => {
        if (autoIds.has(outcome)) outcome.id = id.value = toId(outcome.name);
      });
      unitsField(line, 'Units', outcome, { optional: false });
      field(line, 'Meaning', outcome, 'description');
      action(line, 'Remove', () => {
        cap.outcomes.splice(cap.outcomes.indexOf(outcome), 1);
        render();
        add.focus();
      }).setAttribute('aria-label', 'Remove outcome ' + (oi + 1));
    });
    action(section, 'Add outcome', () => {
      const outcome = { name: '', id: '', description: '' };
      autoIds.add(outcome);
      appendEntry(cap.outcomes, outcome, '#ag-outcome-' + ci + '-' + cap.outcomes.length);
    });
  }

  function render() {
    container.replaceChildren();
    renderCharges();
    if (!offer) return;
    if (!offer.capabilities.length) {
      container.append(node('p', 'cfg-form-card-desc', 'No capabilities yet.'));
    }
    offer.capabilities.forEach((cap, ci) => {
      const box = group(container, 'Capability ' + (ci + 1));
      const grid = node('div', 'cfg-form-grid ag-capability-grid');
      box.append(grid);
      const name = field(grid, 'Capability name', cap, 'name');
      name.id = 'ag-cap-name-' + ci;
      name.addEventListener('change', renderCharges);
      const id = field(grid, 'Capability ID', cap, 'id');
      id.readOnly = savedIds.has(cap);
      id.addEventListener('change', renderCharges);
      // A new capability's ID follows its name until the ID is typed in.
      id.addEventListener('input', () => autoIds.delete(cap));
      name.addEventListener('input', () => {
        if (autoIds.has(cap)) cap.id = id.value = toId(cap.name);
      });
      const every = unitsField(grid, 'Units per report', cap, { optional: true });
      const hint = node('small', 'cfg-field-hint', 'Optional: charged for every report of this capability, on top of its outcome’s units.');
      hint.id = 'ag-cap-units-hint-' + ci;
      every.setAttribute('aria-describedby', hint.id);
      every.parentNode.append(hint);
      field(box, 'Description', cap, 'description');
      renderOutcomes(box, cap, ci);
      action(box, 'Remove capability', () => {
        offer.capabilities.splice(offer.capabilities.indexOf(cap), 1);
        render();
        add.focus();
      });
    });
  }

  // An Agent Card skill's ID may be any string ("extractInvoice"); a capability ID is a plain slug.
  const skillCapabilityId = skill => toId(skill.id) || toId(skill.name);

  function addCapability(skill) {
    if (!offer) return false;
    if (skill && offer.capabilities.some(c => c.id === skillCapabilityId(skill))) {
      status.textContent = 'A capability with this ID already exists.';
      return false;
    }
    const cap = { id: skill ? skillCapabilityId(skill) : '', name: skill?.name || '',
      description: skill?.description || '', outcomes: [] };
    if (!skill) autoIds.add(cap);
    appendEntry(offer.capabilities, cap, '#ag-cap-name-' + offer.capabilities.length);
    return true;
  }
  add.addEventListener('click', () => addCapability());
  publish.addEventListener('change', () => { if (offer) offer.discoverable = publish.checked; });

  window.agentMeteringEditor = {
    reset(agent, availablePlans) {
      offer = read(agent?.document?.metadata?.annotations);
      orgPlans = availablePlans || [];
      plans = [];
      savedIds = new WeakSet();
      autoIds = new WeakSet();
      for (const cap of offer?.capabilities || []) {
        savedIds.add(cap);
        cap.outcomes.forEach(outcome => savedIds.add(outcome));
      }
      add.disabled = publish.disabled = !offer;
      publish.checked = Boolean(offer?.discoverable);
      status.textContent = offer ? '' : 'Stored metering terms could not be read. Other agent details can still be edited.';
      renderMeter();
      render();
    },
    // The plans the agent offers, from the Details step; called on entering the Pricing step.
    offeredPlans(handles) {
      plans = (handles || []).map(handle => orgPlans.find(p => p.planName === handle) || { planName: handle, missing: true });
      renderCharges();
    },
    // "Add to Pricing" beside an Agent Card skill's name (Skills and identity step).
    importButton(parent, skill) {
      if (!offer || typeof skill?.id !== 'string') return;
      const exists = () => offer.capabilities.some(c => c.id === skillCapabilityId(skill));
      const b = action(parent, exists() ? 'Already a capability' : 'Add to Pricing', () => {
        if (addCapability(skill)) b.textContent = 'Added to Pricing';
        b.disabled = true;
      });
      b.disabled = exists();
    },
    problem() {
      return offer ? validate(offer) : '';
    },
    save(doc) { write(doc, offer); },
  };
})();
