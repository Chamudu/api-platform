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

// The agent wizard's Pricing step. Each capability has its outcomes, one count meter and one
// currency, and a price grid: a row for every report and one per outcome, a column per plan.
// One cell is one stored rate, edited in place (a model dropdown, then a price or its tiers), so a report can never match two prices in the same plan.
// The stored annotation keeps its shape: the meter and currency are copied onto every rate.
// State lives here, not in the DOM, so Back/Next and re-rendering keep it.
(function () {
  'use strict';
  const root = document.getElementById('ag-metering');
  if (!root || !window.agentMetering) return;
  const container = root.querySelector('#ag-capabilities');
  const status = root.querySelector('#ag-offer-status');
  const publish = root.querySelector('#ag-show-offer');
  const add = root.querySelector('#ag-add-capability');
  const { read, write, validate, meterFields, validAmount, toId } = window.agentMetering;
  let meters = [];
  try { meters = JSON.parse(document.getElementById('ag-meters-data')?.textContent || '[]') || []; } catch { meters = []; }
  const metersById = new Map(meters.map(meter => [meter.id, meter]));
  // Meters that can count a capability's reports; those with an Outcome ID field can also price outcomes.
  const reportMeters = meters.filter(meter => meterFields(meter, ''));
  const canPriceOutcomes = meter => Boolean(meterFields(meter, 'any'));
  const MODELS = [['Per report', 'Flat'], ['Volume', 'Volume'], ['Graduated', 'Graduated']];
  let offer;
  let orgPlans; // every plan in the organization, to name a plan this agent no longer offers
  let plans = []; // the plans this agent offers (Details → Subscription plans), in that order
  let savedIds;
  let autoIds; // new capabilities and outcomes whose ID still follows their name
  let savedBindings;
  let settings; // capability → { meterId, meter, currency }, applied to each of its rates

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
  function field(parent, label, item, key, options) {
    const wrap = node('label', 'cfg-form-group', label);
    const input = node(options ? 'select' : 'input', 'cfg-form-input');
    if (options) {
      options.forEach(([value, text]) => input.add(new Option(text, value)));
      if (item[key] && !options.some(([value]) => value === item[key])) input.add(new Option(item[key], item[key]));
    }
    input.value = item[key] ?? '';
    input.addEventListener(options ? 'change' : 'input', () => {
      item[key] = input.value.trim();
      status.textContent = '';
    });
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

  // ── Capability-wide meter and currency ─────────────────────────────────
  function settingsOf(cap) {
    let s = settings.get(cap);
    if (!s) {
      const first = cap.rates[0];
      const only = reportMeters.length === 1 ? reportMeters[0] : null;
      s = first
        ? { meterId: first.meterId, meter: first.meter || '', currency: first.currency || 'USD' }
        : { meterId: only?.id, meter: only ? only.displayName || only.id : '', currency: 'USD' };
      settings.set(cap, s);
    }
    return s;
  }
  function applySettings(cap) {
    const s = settingsOf(cap);
    cap.rates.forEach(rate => {
      rate.currency = s.currency;
      if (s.meterId) { rate.meterId = s.meterId; rate.meter = s.meter; }
    });
  }
  function newRate(s, outcome, plan, price) {
    return { meter: s.meter || '', ...(s.meterId ? { meterId: s.meterId } : {}), plan, outcome,
      model: 'Per report', amount: '', currency: s.currency, ...price };
  }

  function meterSelect(parent, cap, ci, s, rerender) {
    const label = node('label', 'cfg-form-group', 'Count meter');
    const select = node('select', 'cfg-form-input');
    select.id = 'ag-meter-' + ci;
    const hint = node('small', 'cfg-field-hint');
    hint.id = select.id + '-hint';
    hint.setAttribute('aria-live', 'polite');
    select.setAttribute('aria-describedby', hint.id);
    label.append(select, hint);
    parent.append(label);

    const current = metersById.get(s.meterId);
    const qualifies = Boolean(meterFields(current, ''));
    select.add(new Option('Select a count meter', ''));
    select.options[0].disabled = true;
    if (s.meter && !qualifies) {
      const saved = new Option(s.meter + (s.meterId ? ' (no longer qualifies)' : ' (unlinked preview)'), s.meterId || '');
      saved.disabled = true;
      select.add(saved);
    }
    reportMeters.forEach(meter => select.add(new Option(
      (meter.displayName || meter.id) + (canPriceOutcomes(meter) ? ' · prices outcomes' : ''), meter.id)));
    if (qualifies) select.value = s.meterId;
    else select.selectedIndex = s.meter ? 1 : 0;

    const fields = meterFields(current, cap.rates.some(rate => rate.outcome) ? 'any' : '');
    if (!reportMeters.length) {
      hint.textContent = 'Create a Requests meter with Agent ID and Capability ID filter fields in Settings → Meters. Add Outcome ID to price outcomes.';
    } else if (fields) {
      hint.textContent = 'Filters: ' + fields.map(f => f.field).join(', ');
    } else {
      hint.textContent = 'Pricing outcomes needs a meter with an Outcome ID field.';
    }
    select.addEventListener('change', () => {
      const meter = metersById.get(select.value);
      if (!meter) return;
      s.meterId = meter.id;
      s.meter = meter.displayName || meter.id;
      applySettings(cap);
      status.textContent = '';
      rerender();
      container.querySelector('#' + select.id)?.focus();
    });
  }

  // ── Price grid ─────────────────────────────────────────────────────────
  function priceCell(td, cap, ci, row, col, s, syncAll) {
    const find = () => cap.rates.find(r => r.plan === col.plan && r.outcome === row.outcome);
    const key = ci + '|' + row.outcome + '|' + col.plan;
    const name = row.label + ', ' + col.label;
    // A cell that already holds a price stays editable, so it can always be cleared.
    function blocked() {
      if (find()) return '';
      const others = cap.rates.filter(r => r.plan === col.plan);
      if (col.missing) return 'This agent does not offer this plan.';
      if (row.outcome === '' && others.some(r => r.outcome !== '')) {
        return 'This plan prices outcomes separately. Clear those prices to price every report.';
      }
      if (row.outcome !== '' && others.some(r => r.outcome === '')) {
        return 'This plan prices every report. Clear that price to price outcomes separately.';
      }
      if (row.outcome !== '' && !canPriceOutcomes(metersById.get(s.meterId))) {
        return 'Choose a count meter with an Outcome ID field to price outcomes.';
      }
      return '';
    }

    const cell = node('div', 'ag-price-cell');
    td.append(cell);
    let controls = [];
    function edited() {
      status.textContent = '';
      syncAll();
    }
    function textInput(item, prop, mode, label, valid) {
      const input = node('input', 'cfg-form-input ag-price-input');
      input.inputMode = mode;
      input.value = item[prop] || '';
      input.setAttribute('aria-label', label);
      input.addEventListener('input', () => {
        item[prop] = input.value.trim();
        input.setAttribute('aria-invalid', String(Boolean(item[prop]) && !valid(item[prop])));
        edited();
      });
      controls.push(input);
      return input;
    }

    // Flat: one price box; an empty box means no price. Volume and Graduated: a line per tier.
    function draw(focus) {
      cell.replaceChildren();
      controls = [];
      const rate = find();
      const model = rate?.model || 'Per report';
      const select = node('select', 'cfg-form-input ag-price-model');
      MODELS.forEach(([value, text]) => select.add(new Option(text, value)));
      select.value = model;
      select.dataset.cell = key;
      select.setAttribute('aria-label', 'Pricing model for ' + name);
      select.addEventListener('change', () => {
        const current = find();
        if (select.value === 'Per report') {
          const amount = current?.tiers?.[0]?.amount || '';
          if (current && amount) {
            delete current.tiers;
            Object.assign(current, { model: 'Per report', amount });
          } else if (current) {
            cap.rates.splice(cap.rates.indexOf(current), 1);
          }
        } else if (current) {
          if (!current.tiers?.length) current.tiers = [{ upTo: '', amount: current.amount || '' }];
          current.model = select.value;
          delete current.amount;
        } else {
          cap.rates.push(newRate(s, row.outcome, col.plan, { model: select.value, tiers: [{ upTo: '', amount: '' }] }));
        }
        draw('select');
        edited();
      });
      cell.append(select);
      controls.push(select);

      if (model === 'Per report') {
        const input = node('input', 'cfg-form-input ag-price-input');
        input.inputMode = 'decimal';
        input.placeholder = '—';
        input.value = rate?.amount || '';
        input.setAttribute('aria-label', 'Price per report for ' + name);
        input.addEventListener('input', () => {
          const value = input.value.trim();
          const existing = find();
          if (!value) {
            if (existing) cap.rates.splice(cap.rates.indexOf(existing), 1);
          } else if (existing) {
            existing.amount = value;
          } else {
            cap.rates.push(newRate(s, row.outcome, col.plan, { amount: value }));
          }
          input.setAttribute('aria-invalid', String(Boolean(value) && !validAmount(value)));
          edited();
        });
        cell.append(input);
        controls.push(input);
      } else {
        rate.tiers.forEach((tier, ti) => {
          const line = node('div', 'ag-tier-line');
          const last = ti === rate.tiers.length - 1;
          if (last) {
            tier.upTo = '';
            line.append(node('span', 'ag-tier-label', rate.tiers.length > 1 ? 'Above' : 'All'));
          } else {
            const upTo = textInput(tier, 'upTo', 'numeric', 'Tier ' + (ti + 1) + ' up to report number, ' + name,
              value => /^[1-9]\d{0,8}$/.test(value));
            upTo.placeholder = 'up to';
            line.append(upTo);
          }
          const price = textInput(tier, 'amount', 'decimal', 'Tier ' + (ti + 1) + ' price per report, ' + name, validAmount);
          price.placeholder = 'price';
          line.append(price);
          if (rate.tiers.length > 1) {
            const removeTier = node('button', 'cfg-icon-btn ag-tier-x');
            removeTier.type = 'button';
            removeTier.innerHTML = '<i class="bi bi-x-lg" aria-hidden="true"></i>';
            removeTier.setAttribute('aria-label', 'Remove tier ' + (ti + 1) + ', ' + name);
            removeTier.addEventListener('click', () => {
              rate.tiers.splice(ti, 1);
              draw('select');
              edited();
            });
            controls.push(removeTier);
            line.append(removeTier);
          }
          cell.append(line);
        });
        const addTier = node('button', 'cfg-link-btn ag-tier-add', '+ Tier');
        addTier.type = 'button';
        addTier.setAttribute('aria-label', 'Add a tier, ' + name);
        addTier.addEventListener('click', () => {
          rate.tiers.push({ upTo: '', amount: '' });
          // The tier that was last now needs its upper bound.
          draw('.ag-tier-line:nth-last-child(3) input');
          edited();
        });
        controls.push(addTier);
        cell.append(addTier);
      }
      if (focus) cell.querySelector(focus)?.focus();
    }
    function sync() {
      const reason = blocked();
      controls.forEach(control => {
        control.disabled = Boolean(reason);
        control.title = reason;
      });
    }
    draw();
    sync();
    return { sync };
  }

  function priceGrid(section, cap, ci, s) {
    const columns = plans.map(p => ({ plan: p.planName, label: p.displayName || p.planName }));
    // A price for a plan the agent no longer offers, or that was deleted, stays visible so it can be cleared.
    cap.rates.forEach(rate => {
      if (rate.plan && !columns.some(c => c.plan === rate.plan)) {
        const known = orgPlans.find(p => p.planName === rate.plan);
        columns.push({ plan: rate.plan, missing: true,
          label: known ? (known.displayName || known.planName) + ' (not offered)' : rate.plan + ' (plan not found)' });
      }
    });
    if (!columns.length) {
      section.append(node('p', 'cfg-form-card-desc', 'Add subscription plans in Details → Subscription plans (needs an A2A or REST interface) to price this capability.'));
      return;
    }
    const rows = [{ outcome: '', label: 'Every report' },
      ...cap.outcomes.filter(o => o.id).map(o => ({ outcome: o.id, label: o.name || o.id }))];

    // The hint sits above the table, not in a <caption>: .cfg-field-hint's display:block would
    // turn a caption into a cell, and outside the table it does not scroll away with the plans.
    const hint = node('p', 'cfg-field-hint ag-price-grid-hint',
      'Price per report for each plan; leave a cell empty for no price. Flat: one price per report. Volume: the tier a plan’s report count reaches prices every report. Graduated: each tier prices its own reports.');
    hint.id = 'ag-price-hint-' + ci;
    section.append(hint);
    const wrap = node('div', 'ag-price-grid-wrap');
    const table = node('table', 'ag-price-grid');
    table.setAttribute('aria-label', 'Prices for ' + (cap.name || 'capability ' + (ci + 1)));
    table.setAttribute('aria-describedby', hint.id);
    const head = table.createTHead().insertRow();
    const corner = node('th', '', 'Reports counted');
    corner.scope = 'col';
    head.append(corner);
    columns.forEach(col => {
      const th = node('th', col.missing ? 'ag-price-missing' : '', col.label);
      th.scope = 'col';
      head.append(th);
    });
    const body = table.createTBody();
    const cells = [];
    const syncAll = () => cells.forEach(c => c.sync());
    rows.forEach(row => {
      const tr = body.insertRow();
      const th = node('th', '', row.label);
      th.scope = 'row';
      if (row.outcome) th.append(node('code', '', row.outcome));
      tr.append(th);
      columns.forEach(col => cells.push(priceCell(tr.insertCell(), cap, ci, row, col, s, syncAll)));
    });
    wrap.append(table);
    section.append(wrap);
    if (cap.outcomes.some(o => !o.id)) {
      section.append(node('p', 'cfg-field-hint', 'Give an outcome an ID to price it.'));
    }
  }

  function reportPreview(section, cap, s) {
    const preview = node('details', 'ag-report-preview');
    preview.append(node('summary', '', 'Preview a matching report'));
    const filters = node('p', 'cfg-form-card-desc');
    const example = node('pre');
    preview.append(filters, example);
    preview.addEventListener('toggle', () => {
      if (!preview.open) return;
      const meter = metersById.get(s.meterId);
      const sample = canPriceOutcomes(meter) ? cap.outcomes.find(o => o.id)?.id : undefined;
      const fields = meterFields(meter, sample || '');
      const values = ['This agent', cap.id, sample];
      filters.textContent = fields
        ? fields.map((f, i) => f.field + ' = ' + values[i]).join(' · ')
        : 'Select a count meter to see its filters.';
      example.textContent = JSON.stringify({ 'wso2.agentMetering': {
        version: 1, eventId: 'e7433308-9e7f-4d1e-a87b-6b75343228d5',
        capabilityId: cap.id, ...(sample ? { outcomeId: sample } : {}),
      } }, null, 2);
    });
    section.append(preview);
  }

  function renderPricing(area, cap, ci) {
    area.replaceChildren();
    const section = group(area, 'Pricing');
    const s = settingsOf(cap);
    const top = node('div', 'cfg-form-grid');
    section.append(top);
    meterSelect(top, cap, ci, s, () => renderPricing(area, cap, ci));
    const currency = field(top, 'Currency code', s, 'currency');
    currency.maxLength = 3;
    currency.autocapitalize = 'characters';
    currency.addEventListener('input', () => {
      s.currency = currency.value = currency.value.trim().toUpperCase();
      applySettings(cap);
    });
    const distinct = key => new Set(cap.rates.map(rate => rate[key] || '')).size > 1;
    if (distinct('meterId') || distinct('meter') || distinct('currency')) {
      section.append(node('p', 'cfg-field-hint', 'These prices were saved with different meters or currencies. Choosing one here applies it to every price in this capability.'));
    }
    priceGrid(section, cap, ci, s);
    reportPreview(section, cap, s);
  }

  // ── Capabilities and outcomes ──────────────────────────────────────────
  function renderOutcomes(box, cap, ci, changed) {
    const section = group(box, 'Reported outcomes');
    if (!cap.outcomes.length) {
      section.append(node('p', 'cfg-form-card-desc', 'No outcomes. Prices then count every report for this capability.'));
    }
    cap.outcomes.forEach((outcome, oi) => {
      const line = node('div', 'ag-outcome-row');
      section.append(line);
      const name = field(line, 'Outcome name', outcome, 'name');
      name.id = 'ag-outcome-' + ci + '-' + oi;
      name.addEventListener('change', changed);
      const id = field(line, 'Outcome ID', outcome, 'id');
      id.readOnly = savedIds.has(outcome);
      // An ID change moves its prices with it; clearing an ID that has prices is refused.
      let previous = outcome.id;
      // A new outcome's ID follows its name until the ID is typed in.
      id.addEventListener('input', () => autoIds.delete(outcome));
      name.addEventListener('input', () => {
        if (!autoIds.has(outcome)) return;
        const next = toId(outcome.name);
        if (previous && next) cap.rates.filter(r => r.outcome === previous).forEach(r => { r.outcome = next; });
        if (next || !cap.rates.some(r => r.outcome === previous)) outcome.id = id.value = previous = next;
      });
      id.addEventListener('change', () => {
        if (previous && !outcome.id && cap.rates.some(r => r.outcome === previous)) {
          outcome.id = id.value = previous;
          status.textContent = 'Remove this outcome’s prices before clearing its ID.';
          return;
        }
        if (previous && outcome.id) cap.rates.filter(r => r.outcome === previous).forEach(r => { r.outcome = outcome.id; });
        previous = outcome.id;
        changed();
      });
      field(line, 'Meaning', outcome, 'description');
      action(line, 'Remove', () => {
        const priced = outcome.id && cap.rates.some(r => r.outcome === outcome.id);
        if (priced && !window.confirm('Remove the outcome “' + (outcome.name || outcome.id) + '” and its prices?')) return;
        cap.outcomes.splice(cap.outcomes.indexOf(outcome), 1);
        if (outcome.id) cap.rates = cap.rates.filter(r => r.outcome !== outcome.id);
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
    if (!offer) return;
    if (!offer.capabilities.length) {
      container.append(node('p', 'cfg-form-card-desc', 'No capabilities yet.'));
    }
    offer.capabilities.forEach((cap, ci) => {
      const box = group(container, 'Capability ' + (ci + 1));
      const grid = node('div', 'cfg-form-grid');
      box.append(grid);
      const name = field(grid, 'Capability name', cap, 'name');
      name.id = 'ag-cap-name-' + ci;
      const id = field(grid, 'Capability ID', cap, 'id');
      id.readOnly = savedIds.has(cap);
      // A new capability's ID follows its name until the ID is typed in.
      id.addEventListener('input', () => autoIds.delete(cap));
      name.addEventListener('input', () => {
        if (autoIds.has(cap)) cap.id = id.value = toId(cap.name);
      });
      field(box, 'Description', cap, 'description');
      const pricing = node('div');
      renderOutcomes(box, cap, ci, () => renderPricing(pricing, cap, ci));
      box.append(pricing);
      renderPricing(pricing, cap, ci);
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
      description: skill?.description || '', outcomes: [], rates: [] };
    if (!skill) autoIds.add(cap);
    appendEntry(offer.capabilities, cap, '#ag-cap-name-' + offer.capabilities.length);
    return true;
  }
  add.addEventListener('click', () => addCapability());
  publish.addEventListener('change', () => { if (offer) offer.discoverable = publish.checked; });

  function validBinding(rate) {
    if (meterFields(metersById.get(rate.meterId), rate.outcome)) return true;
    // Keep a legacy preview, or a meter that has since changed, through unrelated edits.
    const saved = savedBindings.get(rate);
    return saved && saved.meterId === rate.meterId && saved.outcome === rate.outcome && saved.plan === rate.plan;
  }

  window.agentMeteringEditor = {
    reset(agent, availablePlans) {
      offer = read(agent?.document?.metadata?.annotations);
      orgPlans = availablePlans || [];
      plans = [];
      savedIds = new WeakSet();
      autoIds = new WeakSet();
      savedBindings = new WeakMap();
      settings = new WeakMap();
      for (const cap of offer?.capabilities || []) {
        savedIds.add(cap);
        cap.outcomes.forEach(outcome => savedIds.add(outcome));
        cap.rates.forEach(rate => {
          rate.model ??= 'Per report';
          savedBindings.set(rate, { meterId: rate.meterId, outcome: rate.outcome, plan: rate.plan });
        });
      }
      add.disabled = publish.disabled = !offer;
      publish.checked = Boolean(offer?.discoverable);
      status.textContent = offer ? '' : 'Stored metering terms could not be read. Other agent details can still be edited.';
      render();
    },
    // The plans the agent offers, from the Details step; called on entering the Pricing step.
    offeredPlans(handles) {
      plans = (handles || []).map(handle => orgPlans.find(p => p.planName === handle) || { planName: handle });
      render();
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
      if (!offer) return '';
      const offered = new Set(plans.map(p => p.planName));
      if (offer.capabilities.some(cap => cap.rates.some(rate => !offered.has(rate.plan)))) {
        return 'Clear the prices in the “not offered” or “plan not found” columns, or add those plans again in Details → Subscription plans.';
      }
      if (offer.capabilities.some(cap => cap.rates.some(rate => !validBinding(rate)))) {
        return 'Select a count meter for each priced capability. Outcome prices need one with an Outcome ID field.';
      }
      return validate(offer);
    },
    save(doc) { write(doc, offer); },
  };
})();
