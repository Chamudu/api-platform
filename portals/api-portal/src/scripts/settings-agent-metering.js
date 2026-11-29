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
// report (every report of a capability, or one outcome) a number of units. Money comes
// from the plans: a usage plan prices the organization's "Agent units" meter, and the table at the
// end shows what each report costs on each plan this agent offers.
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
  const publishState = root.querySelector('#ag-show-offer-state');
  // Above the capabilities: the step's summary, the plan to preview prices on, expand/collapse all.
  const toolbar = node('div', 'ag-cap-toolbar');
  container.before(toolbar);
  const suggestBox = root.querySelector('#ag-skill-suggestions') || (() => {
    const box = document.createElement('div');
    box.id = 'ag-skill-suggestions';
    container.after(box);
    return box;
  })();
  const { read, write, validate, toId, validUnits, UNITS_METER, unitsMeterIds, unitsMeterState, chargeSummary, inlineCharge, reportUnits, planUnitSummary } = window.agentMetering;
  let meters = [];
  try { meters = JSON.parse(document.getElementById('ag-meters-data')?.textContent || '[]') || []; } catch { meters = []; }
  let offer;
  let orgPlans = []; // every plan in the organization
  let plans = []; // the plans this agent offers (Details → Subscription plans), in that order
  let savedIds;
  const collapsedGroups = new WeakSet(); // capabilities whose outcomes are folded in the charges table
  let previewPlan = null; // the plan whose prices the step shows; '' for every offered plan; null until chosen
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
  // The price line under each units field, refreshed with the charges table.
  let pricePreviews = [];
  let priceLineIds = 0;
  const agentHandle = () => document.getElementById('ag-handle')?.value.trim() || '';
  // Units: a whole number is stored as a number; anything else is kept as typed, so validation names it.
  // `dims()` gives the report's agent, capability and outcome IDs, for the price line under the field.
  // `total()` gives the units a report adds up when they differ from the field's own (an outcome adds
  // its capability's units per report), with `totalNote()` saying so on the price line.
  function unitsField(parent, label, item, { optional, dims, total, totalNote }, onInput) {
    const wrap = node('label', 'cfg-form-group ag-units-field', label);
    const input = node('input', 'cfg-form-input');
    let line;
    if (dims) {
      line = node('small', 'ag-units-price');
      line.id = 'ag-units-price-' + (++priceLineIds);
      line.setAttribute('aria-live', 'polite');
      // The label wraps the line too: name the input by its label only, and describe it by the line.
      input.setAttribute('aria-label', label);
      input.setAttribute('aria-describedby', line.id);
      input.priceLine = line;
      const update = () => {
        const text = inlineCharge(previewPlans().filter(p => !p.missing).map(p => ({ name: p.displayName || p.planName, pricing: p.pricing })),
          dims(), total ? total() : item.units, unitsMeterIds(meters));
        const note = text && totalNote ? totalNote() : '';
        line.textContent = text + (note ? ' (' + note + ')' : '');
      };
      pricePreviews.push(update);
      update();
    }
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
    if (line) wrap.append(line);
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
        + 'Price ' + (names.length > 1 ? 'one' : 'it') + ' in a usage plan (Settings → Subscription Plans) to charge for this agent’s capabilities and outcomes.'));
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

  // ── What each report costs on each plan ─────────────────────────────────
  const count = n => Number(n).toLocaleString('en-US');

  // The offered plans the step shows prices for: the chosen one, or all of them.
  const previewPlans = () => (previewPlan ? plans.filter(p => p.planName === previewPlan) : plans);

  function renderCharges() {
    pricePreviews.forEach(update => update());
    if (!chargesBox) return;
    chargesBox.replaceChildren();
    if (!offer || !offer.capabilities.length) return;
    chargesBox.append(node('h4', 'ag-charges-title', 'How plans charge this agent'));
    if (!plans.length) {
      chargesBox.append(node('p', 'cfg-form-card-desc',
        'Add subscription plans in Details → Subscription plans (needs an A2A or REST interface) to see what each report costs.'));
      return;
    }
    const hint = node('p', 'cfg-field-hint ag-charges-hint',
      'The price of one report: its units times the plan’s price per unit. A report of an outcome also adds its capability’s units per report. '
      + 'Plans are set up in Settings → Subscription Plans.');
    hint.id = 'ag-charges-hint';
    chargesBox.append(hint);
    const agentId = document.getElementById('ag-handle')?.value.trim() || '';
    const ids = unitsMeterIds(meters);
    // A group per capability: its own row (units per report, if any), then its outcomes, which fold.
    const groups = offer.capabilities.filter(cap => cap.units !== undefined || cap.outcomes.length);
    if (!groups.length) {
      chargesBox.append(node('p', 'cfg-form-card-desc', 'Give a capability or an outcome units to see its price.'));
      return;
    }
    const wrap = node('div', 'ag-price-grid-wrap');
    const table = node('table', 'ag-price-grid');
    table.setAttribute('aria-label', 'What each capability and outcome costs on each plan');
    table.setAttribute('aria-describedby', hint.id);
    // Each plan's heading carries its price per unit, so the cells below read as units × that price.
    const head = table.createTHead().insertRow();
    ['Capability / outcome', 'Units'].forEach(text => {
      const th = node('th', '', text);
      th.scope = 'col';
      head.append(th);
    });
    previewPlans().forEach(plan => {
      const th = node('th', '', plan.displayName || plan.planName);
      th.scope = 'col';
      (plan.missing ? [] : planUnitSummary(plan.pricing, agentId, ids))
        .forEach(line => th.append(node('div', 'ag-charge-unit', line)));
      head.append(th);
    });
    // A tiered price lists its model, then a line per tier.
    const priceCells = (tr, linesFor) => previewPlans().forEach(plan => {
      const td = tr.insertCell();
      const lines = plan.missing ? ['Plan not found'] : linesFor(plan);
      lines.forEach((line, i) => td.append(node('div', lines.length > 1 && !i ? 'ag-charge-line ag-charge-model' : 'ag-charge-line', line)));
    });
    groups.forEach((cap, gi) => {
      const body = table.createTBody();
      body.className = 'ag-charge-group';
      const folded = collapsedGroups.has(cap) && cap.outcomes.length > 0;
      const own = validUnits(cap.units);
      const capRow = body.insertRow();
      capRow.className = 'ag-charge-cap';
      const th = node('th');
      th.scope = 'row';
      const name = cap.name || cap.id || 'Unnamed capability';
      if (cap.outcomes.length) {
        const toggle = node('button', 'ag-charge-toggle');
        toggle.type = 'button';
        toggle.dataset.group = String(gi);
        toggle.setAttribute('aria-expanded', String(!folded));
        toggle.setAttribute('aria-controls', cap.outcomes.map((_, oi) => 'ag-charge-' + gi + '-' + oi).join(' '));
        const icon = node('i', 'bi bi-chevron-right');
        icon.setAttribute('aria-hidden', 'true');
        toggle.append(icon, node('span', '', name));
        toggle.addEventListener('click', () => {
          if (collapsedGroups.has(cap)) collapsedGroups.delete(cap);
          else collapsedGroups.add(cap);
          renderCharges();
          chargesBox.querySelector('.ag-charge-toggle[data-group="' + gi + '"]')?.focus();
        });
        th.append(toggle);
      } else {
        th.append(node('span', 'ag-charge-cap-name', name));
      }
      if (cap.id) th.append(node('code', '', cap.id));
      if (folded) th.append(node('span', 'ag-charge-count', cap.outcomes.length === 1 ? '1 outcome' : cap.outcomes.length + ' outcomes'));
      if (cap.units !== undefined) {
        th.append(node('small', 'ag-charge-sub', cap.outcomes.length
          ? 'Every report: alone without an outcome, otherwise added to its outcome'
          : 'Every report'));
      }
      capRow.append(th);
      capRow.insertCell().textContent = own ? count(cap.units) : '—';
      priceCells(capRow, plan => (cap.units !== undefined
        ? chargeSummary(plan.pricing, { agentId, capabilityId: cap.id }, cap.units, ids)
        : ['By outcome']));
      if (folded) return;
      cap.outcomes.forEach((o, oi) => {
        const tr = body.insertRow();
        tr.className = 'ag-charge-outcome';
        tr.id = 'ag-charge-' + gi + '-' + oi;
        const oth = node('th', '', o.name || o.id || 'Unnamed outcome');
        oth.scope = 'row';
        if (o.id) oth.append(node('code', '', o.id));
        tr.append(oth);
        // One report of the outcome is one event: the outcome's units plus the capability's own.
        const total = reportUnits(cap, o);
        const unitsCell = tr.insertCell();
        unitsCell.textContent = validUnits(total) ? count(total) : '—';
        if (own && validUnits(o.units)) unitsCell.append(node('small', 'ag-charge-sub', count(o.units) + ' + ' + count(cap.units) + ' per report'));
        priceCells(tr, plan => chargeSummary(plan.pricing, { agentId, capabilityId: cap.id, outcomeId: o.id }, total, ids));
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
    renderOverview();
  }

  // ── Toolbar: summary, price preview plan, expand/collapse all ───────────
  let overview;
  function renderOverview() {
    if (!overview) return;
    const caps = offer ? offer.capabilities : [];
    if (!caps.length) { overview.textContent = ''; return; }
    const outcomes = caps.reduce((n, c) => n + c.outcomes.length, 0);
    const problems = caps.filter(capProblem).length;
    overview.replaceChildren(document.createTextNode((caps.length === 1 ? '1 capability' : caps.length + ' capabilities')
      + ' · ' + (outcomes === 1 ? '1 outcome' : outcomes + ' outcomes')));
    if (problems) overview.append(' · ', node('span', 'ag-overview-problem', problems + ' need' + (problems === 1 ? 's' : '') + ' attention'));
  }

  function renderToolbar() {
    toolbar.replaceChildren();
    overview = null;
    if (!offer || !offer.capabilities.length) return;
    overview = node('p', 'ag-offer-overview');
    overview.setAttribute('role', 'status');
    toolbar.append(overview);
    renderOverview();
    const tools = node('div', 'ag-cap-tools');
    toolbar.append(tools);
    if (offer.capabilities.some(c => savedIds.has(c) || c.outcomes.some(o => savedIds.has(o)))) {
      const note = node('p', 'ag-id-note');
      const icon = node('i', 'bi bi-lock-fill');
      icon.setAttribute('aria-hidden', 'true');
      note.append(icon, ' IDs are locked once saved, because reports and plan filters use them.');
      toolbar.append(note);
    }
    // One plan at a time keeps the price lines short when the agent offers several plans.
    if (plans.length > 1) {
      const wrap = node('label', 'ag-preview-plan', 'Prices on');
      const select = node('select', 'cfg-form-input');
      select.append(new Option('All plans', ''));
      plans.forEach(p => select.append(new Option(p.displayName || p.planName, p.planName)));
      select.value = previewPlan || '';
      select.addEventListener('change', () => {
        previewPlan = select.value;
        renderCharges();
      });
      wrap.append(select);
      tools.append(wrap);
    }
    if (offer.capabilities.length > 3) {
      const all = open => () => container.querySelectorAll('details.ag-cap').forEach(d => {
        d.open = open;
        offer.capabilities.forEach(c => (open ? isOpen.add(c) : isOpen.delete(c)));
      });
      action(tools, 'Expand all', all(true)).classList.add('ag-tool-btn');
      action(tools, 'Collapse all', all(false)).classList.add('ag-tool-btn');
    }
  }

  // An ID is shown as text under its name: it follows the name until edited, and once saved it is
  // locked, because reports and plan price filters use it. "Edit" swaps the text for an input.
  const editingId = new WeakSet();
  const LOCKED_HINT = 'Locked: reports and plan filters use this ID, so it can’t change after saving.';
  const ID_HINT = 'Reports send this ID, and it can’t change after saving. Name what the capability does (convert-document) '
    + 'or what happened (converted, failed), never a price, unit or plan (per-pdf). '
    + 'Up to 128 lowercase letters, digits, dots, hyphens or underscores.';
  function idControl(cell, item, { label, inputId, onChange, refresh }) {
    const box = node('div', 'ag-id');
    cell.append(box);
    let code;
    let input;
    const show = () => {
      box.replaceChildren();
      code = input = null;
      if (editingId.has(item) && !savedIds.has(item)) {
        input = field(box, label, item, 'id', refresh);
        input.id = inputId;
        input.spellcheck = false;
        input.placeholder = label === 'Capability ID' ? 'convert-document' : 'converted';
        const hint = node('small', 'cfg-field-hint', ID_HINT);
        hint.id = inputId + '-hint';
        input.setAttribute('aria-describedby', hint.id);
        input.parentNode.append(hint);
        input.addEventListener('input', () => autoIds.delete(item));
        input.addEventListener('change', onChange);
        return;
      }
      box.append(node('span', 'ag-id-label', 'ID'));
      code = node('code', 'ag-id-value', item.id || '—');
      box.append(code);
      if (savedIds.has(item)) {
        // The icon only: the reason is said once above the capabilities, and here as a tooltip and
        // for screen readers.
        const lock = node('span', 'ag-id-locked');
        lock.title = LOCKED_HINT;
        const icon = node('i', 'bi bi-lock-fill');
        icon.setAttribute('aria-hidden', 'true');
        lock.append(icon, node('span', 'visually-hidden', LOCKED_HINT));
        box.append(lock);
        return;
      }
      const edit = action(box, 'Edit', () => {
        editingId.add(item);
        show();
        input.focus();
      });
      edit.className = 'ag-id-edit';
      edit.setAttribute('aria-label', 'Edit ' + label);
    };
    show();
    // The name changed: an ID that follows it is shown again.
    return () => {
      if (code) code.textContent = item.id || '—';
      if (input) input.value = item.id || '';
    };
  }

  function renderOutcomes(box, cap, ci, refresh) {
    const section = group(box, 'Reported outcomes');
    if (!cap.outcomes.length) {
      // A starting point: the two outcomes most capabilities report, or a charge on every report.
      const start = node('div', 'ag-outcome-start');
      start.append(node('p', 'cfg-form-card-desc', validUnits(cap.units)
        ? 'No outcomes: every report of this capability is charged its units per report.'
        : 'No outcomes yet. Charge by what happened (outcomes), or by every report of this capability.'));
      const buttons = node('div', 'ag-outcome-start-actions');
      start.append(buttons);
      action(buttons, 'Add Success and Failure', () => {
        ['Success', 'Failure'].forEach(label => {
          const outcome = { name: label, id: label.toLowerCase(), description: '' };
          autoIds.add(outcome);
          cap.outcomes.push(outcome);
        });
        render();
        container.querySelector('#ag-outcome-units-' + ci + '-0')?.focus();
      });
      if (!validUnits(cap.units)) {
        action(buttons, 'Charge every report instead', () => container.querySelector('#ag-cap-units-' + ci)?.focus());
      }
      section.append(start);
    }
    cap.outcomes.forEach((outcome, oi) => {
      const line = node('div', 'ag-outcome-row');
      section.append(line);
      const cell = node('div', 'ag-name-cell');
      line.append(cell);
      const name = field(cell, 'Outcome name', outcome, 'name', refresh);
      name.placeholder = 'e.g. Converted';
      name.id = 'ag-outcome-' + ci + '-' + oi;
      name.addEventListener('change', renderCharges);
      const syncId = idControl(cell, outcome, { label: 'Outcome ID', inputId: 'ag-outcome-id-' + ci + '-' + oi, onChange: renderCharges, refresh });
      // A new outcome's ID follows its name until the ID is typed in.
      name.addEventListener('input', () => {
        if (autoIds.has(outcome)) outcome.id = toId(outcome.name);
        syncId();
        renderCharges();
      });
      const units = unitsField(line, 'Units', outcome, { optional: false,
        dims: () => ({ agentId: agentHandle(), capabilityId: cap.id, outcomeId: outcome.id }),
        total: () => reportUnits(cap, outcome),
        totalNote: () => (validUnits(cap.units) ? 'with the capability’s ' + count(cap.units) + ' per report: '
          + count(reportUnits(cap, outcome)) + ' units' : '') }, refresh);
      units.id = 'ag-outcome-units-' + ci + '-' + oi;
      field(line, 'Description (optional)', outcome, 'description').placeholder = 'Shown to consumers, e.g. One document converted to PDF';
      action(line, 'Remove', () => {
        cap.outcomes.splice(cap.outcomes.indexOf(outcome), 1);
        render();
        add.focus();
      }).setAttribute('aria-label', 'Remove outcome ' + (oi + 1));
      // The price line spans the row, under its fields.
      line.append(units.priceLine);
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
    const cell = node('div', 'ag-name-cell');
    grid.append(cell);
    const name = field(cell, 'Capability name', cap, 'name', refresh);
    name.placeholder = 'e.g. Convert document';
    name.id = 'ag-cap-name-' + ci;
    name.addEventListener('change', renderCharges);
    const syncId = idControl(cell, cap, { label: 'Capability ID', inputId: 'ag-cap-id-' + ci,
      onChange: () => { renderCharges(); renderSuggestions(); }, refresh });
    // A new capability's ID follows its name until the ID is typed in.
    name.addEventListener('input', () => {
      if (autoIds.has(cap)) cap.id = toId(cap.name);
      syncId();
      refresh();
    });
    const every = unitsField(grid, 'Units per report', cap, { optional: true,
      dims: () => ({ agentId: agentHandle(), capabilityId: cap.id }) }, refresh);
    every.id = 'ag-cap-units-' + ci;
    const hint = node('small', 'cfg-field-hint', 'Optional: charged for every report of this capability, on top of its outcome’s units.');
    hint.id = 'ag-cap-units-hint-' + ci;
    every.setAttribute('aria-describedby', hint.id + ' ' + every.priceLine.id);
    every.parentNode.append(hint);
    field(box, 'Description (optional)', cap, 'description').placeholder = 'Shown to consumers on the agent page';
    renderOutcomes(box, cap, ci, refresh);
    action(box, 'Remove capability', () => {
      const at = offer.capabilities.indexOf(cap);
      offer.capabilities.splice(at, 1);
      render();
      // Focus stays in the list: the next capability, else the previous one, else "Add".
      const heads = container.querySelectorAll('.ag-cap-head');
      (heads[Math.min(at, heads.length - 1)] || add).focus();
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
    pricePreviews = [];
    renderToolbar();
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
  // What the switch means for consumers, and that billing does not depend on it.
  function renderPublishState() {
    if (!publishState) return;
    publishState.textContent = !offer ? ''
      : publish.checked ? 'Shown: consumers see these capabilities, their units and plan prices on the agent page.'
        : 'Hidden: consumers don’t see capability pricing on the agent page. Reports are still metered and billed by the plans.';
  }
  publish.addEventListener('change', () => {
    if (offer) offer.discoverable = publish.checked;
    renderPublishState();
  });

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
      previewPlan = null;
      renderPublishState();
      status.textContent = offer ? '' : 'Stored metering terms could not be read. Other agent details can still be edited.';
      renderMeter();
      render();
    },
    // The plans the agent offers, from the Details step; called on entering the Pricing step.
    offeredPlans(handles) {
      plans = (handles || []).map(handle => orgPlans.find(p => p.planName === handle) || { planName: handle, missing: true });
      // A plan no longer offered is not previewed; with more than three plans, one is shown at a time.
      if (previewPlan && !plans.some(p => p.planName === previewPlan)) previewPlan = null;
      if (previewPlan === null && plans.length > 3) previewPlan = plans[0].planName;
      renderToolbar();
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
      if (cap) {
        isOpen.add(cap);
        // An ID problem: show the unsaved IDs of that capability as inputs.
        if (/ ID\b/.test(problem)) [cap, ...cap.outcomes].forEach(item => editingId.add(item));
        render();
      }
      return problem;
    },
    save(doc) { write(doc, offer); },
  };
})();
