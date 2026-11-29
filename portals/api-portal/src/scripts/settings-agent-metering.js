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
  // Agent Card skills not priced yet; created after the capabilities when a cached page lacks it.
  const suggestBox = root.querySelector('#ag-skill-suggestions') || (() => {
    const box = document.createElement('div');
    box.id = 'ag-skill-suggestions';
    container.after(box);
    return box;
  })();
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
  // `onInput` runs after each edit (a capability's summary line follows its fields).
  function field(parent, label, item, key, onInput) {
    const wrap = node('label', 'cfg-form-group', label);
    const input = node('input', 'cfg-form-input');
    input.value = item[key] ?? '';
    input.addEventListener('input', () => {
      item[key] = input.value.trim();
      status.textContent = '';
      onInput?.();
    });
    wrap.append(input);
    parent.append(wrap);
    return input;
  }
  // Units: a whole number is stored as a number; anything else is kept as typed, so validation names it.
  function unitsField(parent, label, item, { optional }, onInput) {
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
      onInput?.();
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
  // Each capability is an accordion: a summary line (name, ID, units, problems) that opens on its
  // fields. New capabilities open, and a failed Next opens the one with the problem.
  const isOpen = new WeakSet();

  // The problem of one capability on its own, for its summary badge (an ID used twice is reported by
  // the whole-offer check on Next).
  const capProblem = cap => validate({ discoverable: false, capabilities: [cap] });

  function capSummary(head, cap) {
    head.replaceChildren();
    const title = node('span', 'ag-cap-title');
    title.append(node('strong', '', cap.name || 'Unnamed capability'));
    if (cap.id) title.append(node('code', '', cap.id));
    head.append(title);
    const meta = node('span', 'ag-cap-meta');
    const parts = [];
    if (validUnits(cap.units)) parts.push(count(cap.units) + (cap.units === 1 ? ' unit' : ' units') + ' per report');
    parts.push(cap.outcomes.length === 1 ? '1 outcome' : cap.outcomes.length + ' outcomes');
    meta.textContent = parts.join(' · ');
    head.append(meta);
    if (skillsState === 'ready' && skills.length && cap.id && !skillIds().has(cap.id)) {
      head.append(node('span', 'ag-cap-badge', 'Not an Agent Card skill'));
    }
    if (capProblem(cap)) head.append(node('span', 'ag-cap-badge ag-cap-badge-problem', 'Needs attention'));
  }

  function renderOutcomes(box, cap, ci, refresh) {
    const section = group(box, 'Reported outcomes');
    if (!cap.outcomes.length) {
      section.append(node('p', 'cfg-form-card-desc', 'No outcomes. Give the capability units per report to charge for every report.'));
    }
    cap.outcomes.forEach((outcome, oi) => {
      const line = node('div', 'ag-outcome-row');
      section.append(line);
      const name = field(line, 'Outcome name', outcome, 'name', refresh);
      name.id = 'ag-outcome-' + ci + '-' + oi;
      name.addEventListener('change', renderCharges);
      const id = field(line, 'Outcome ID', outcome, 'id', refresh);
      id.readOnly = savedIds.has(outcome);
      // A new outcome's ID follows its name until the ID is typed in.
      id.addEventListener('input', () => autoIds.delete(outcome));
      id.addEventListener('change', renderCharges);
      name.addEventListener('input', () => {
        if (autoIds.has(outcome)) outcome.id = id.value = toId(outcome.name);
      });
      unitsField(line, 'Units', outcome, { optional: false }, refresh);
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

  function renderCapability(list, cap, ci) {
    const item = node('details', 'ag-cap');
    item.open = isOpen.has(cap);
    item.addEventListener('toggle', () => { if (item.open) isOpen.add(cap); else isOpen.delete(cap); });
    const head = node('summary', 'ag-cap-head');
    item.append(head);
    const refresh = () => capSummary(head, cap);
    refresh();
    const box = node('div', 'ag-cap-body');
    item.append(box);
    const grid = node('div', 'cfg-form-grid ag-capability-grid');
    box.append(grid);
    const name = field(grid, 'Capability name', cap, 'name', refresh);
    name.id = 'ag-cap-name-' + ci;
    name.addEventListener('change', renderCharges);
    const id = field(grid, 'Capability ID', cap, 'id', refresh);
    id.readOnly = savedIds.has(cap);
    id.addEventListener('change', () => { renderCharges(); renderSuggestions(); });
    // A new capability's ID follows its name until the ID is typed in.
    id.addEventListener('input', () => autoIds.delete(cap));
    name.addEventListener('input', () => {
      if (autoIds.has(cap)) cap.id = id.value = toId(cap.name);
      refresh();
    });
    const every = unitsField(grid, 'Units per report', cap, { optional: true }, refresh);
    const hint = node('small', 'cfg-field-hint', 'Optional: charged for every report of this capability, on top of its outcome’s units.');
    hint.id = 'ag-cap-units-hint-' + ci;
    every.setAttribute('aria-describedby', hint.id);
    every.parentNode.append(hint);
    field(box, 'Description', cap, 'description');
    renderOutcomes(box, cap, ci, refresh);
    action(box, 'Remove capability', () => {
      offer.capabilities.splice(offer.capabilities.indexOf(cap), 1);
      render();
      add.focus();
    });
    list.append(item);
  }

  // ── Agent Card skills, offered as capabilities ─────────────────────────
  // 'none' (no Agent Card), 'loading', 'ready', 'unread' (the stored card could not be fetched) or
  // 'invalid' (the chosen card is not JSON). Skills are suggestions: nothing is priced until added.
  let skills = [];
  let skillsState = 'none';
  let skillsRun = 0;

  // An Agent Card skill's ID may be any string ("extractInvoice"); a capability ID is a plain slug.
  const skillCapabilityId = skill => toId(skill.id) || toId(skill.name);
  const skillIds = () => new Set(skills.map(skillCapabilityId));
  const unpricedSkills = () => {
    const taken = new Set(offer.capabilities.map(c => c.id));
    const seen = new Set();
    return skills.filter(skill => {
      const id = skillCapabilityId(skill);
      if (!id || taken.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  };

  function renderSuggestions() {
    if (!suggestBox) return;
    suggestBox.replaceChildren();
    if (!offer) return;
    const empty = !offer.capabilities.length;
    const message = {
      loading: 'Reading the Agent Card’s skills…',
      unread: 'The stored Agent Card could not be read, so its skills can’t be suggested. Reload the page to try again.',
      invalid: 'The chosen Agent Card is not valid JSON, so its skills can’t be suggested.',
    }[skillsState];
    const open = skillsState === 'ready' ? unpricedSkills() : [];
    if (!message && !open.length) {
      if (empty) {
        suggestBox.append(node('p', 'cfg-form-card-desc ag-cap-empty',
          skillsState === 'ready' ? 'No priced capabilities yet. Add the capabilities this agent reports.'
            : 'No priced capabilities yet. Add the capabilities this agent reports. With an A2A interface, the Agent Card’s skills are suggested here.'));
      }
      return;
    }
    const box = node('div', 'ag-suggest' + (empty ? ' ag-suggest-empty' : ''));
    suggestBox.append(box);
    const head = node('div', 'ag-suggest-head');
    box.append(head);
    const title = node('div');
    title.append(node('h4', 'ag-suggest-title', empty ? 'Start from the Agent Card' : 'From the Agent Card, not priced yet'));
    title.append(node('p', 'cfg-field-hint', empty
      ? 'No priced capabilities yet. Each skill the Agent Card lists can become a capability; you then give it units.'
      : 'Skills the Agent Card lists that have no capability here.'));
    head.append(title);
    if (message) {
      box.append(node('p', 'cfg-form-card-desc', message));
      return;
    }
    if (open.length > 1) {
      action(head, 'Add all (' + open.length + ')', () => {
        const before = offer.capabilities.length;
        open.forEach(skill => offer.capabilities.push(skillCapability(skill)));
        render();
        container.querySelector('#ag-cap-name-' + before)?.focus();
      });
    }
    const list = node('ul', 'ag-suggest-list');
    box.append(list);
    open.forEach(skill => {
      const li = node('li', 'ag-suggest-item');
      const text = node('div', 'ag-suggest-text');
      const name = node('span', 'ag-suggest-name', skill.name || skill.id);
      name.append(node('code', '', skillCapabilityId(skill)));
      text.append(name);
      if (skill.description) text.append(node('span', 'ag-suggest-desc', skill.description));
      li.append(text);
      action(li, 'Add', () => addCapability(skill)).setAttribute('aria-label', 'Add ' + (skill.name || skill.id) + ' as a capability');
      list.append(li);
    });
  }

  function render() {
    container.replaceChildren();
    renderCharges();
    renderSuggestions();
    if (!offer) return;
    if (!offer.capabilities.length) return;
    const list = node('div', 'ag-cap-list');
    container.append(list);
    offer.capabilities.forEach((cap, ci) => renderCapability(list, cap, ci));
  }

  function skillCapability(skill) {
    const cap = { id: skillCapabilityId(skill), name: String(skill.name || skill.id || ''),
      description: typeof skill.description === 'string' ? skill.description : '', outcomes: [] };
    isOpen.add(cap);
    return cap;
  }

  function addCapability(skill) {
    if (!offer) return false;
    if (skill && offer.capabilities.some(c => c.id === skillCapabilityId(skill))) {
      status.textContent = 'A capability with this ID already exists.';
      return false;
    }
    const cap = skill ? skillCapability(skill) : { id: '', name: '', description: '', outcomes: [] };
    if (!skill) autoIds.add(cap);
    isOpen.add(cap);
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
      skills = [];
      skillsState = 'none';
      skillsRun++;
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
    // The Agent Card's skills, suggested as capabilities; called on entering the Pricing step with
    // the skills (or a promise of them): an array, null (the card is not JSON), 'unread' (the stored
    // card could not be fetched), or undefined when the agent has no Agent Card.
    cardSkills(source) {
      const run = ++skillsRun;
      const settle = value => {
        if (run !== skillsRun) return;
        if (Array.isArray(value)) {
          skills = value.filter(s => s && typeof s === 'object' && (typeof s.id === 'string' || typeof s.name === 'string')
            && skillCapabilityId(s));
          skillsState = 'ready';
        } else {
          skills = [];
          skillsState = value === null ? 'invalid' : value === 'unread' ? 'unread' : 'none';
        }
        render();
      };
      if (source && typeof source.then === 'function') {
        skillsState = 'loading';
        renderSuggestions();
        source.then(settle, () => settle('unread'));
      } else {
        settle(source);
      }
    },
    // The first problem, with the capability it is in opened so its fields are in view.
    problem() {
      if (!offer) return '';
      const problem = validate(offer);
      const cap = problem && (offer.capabilities.find(capProblem)
        || offer.capabilities.find(c => c.name && problem.startsWith(c.name + ':')));
      if (cap && !isOpen.has(cap)) {
        isOpen.add(cap);
        render();
      }
      return problem;
    },
    save(doc) { write(doc, offer); },
  };
})();
