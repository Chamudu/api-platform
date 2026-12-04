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

// The agent page's plan pricing dialog (agent-plan-pricing.hbs): every plan's prices are in the page
// already, one panel per plan; this opens the dialog on a plan and switches between plan tabs.
// It opens from a plan card's "View pricing", a click anywhere else on a plan card, and the Pricing
// section's "See plan pricing". "Subscribe to …" closes it and starts that plan card's own subscribe.
(function () {
  'use strict';
  const overlay = document.querySelector('[data-plan-pricing-dialog]');
  if (!overlay) return;
  const dialog = overlay.querySelector('[role="dialog"]');
  const tabs = [...overlay.querySelectorAll('[data-apd-tab]')];
  const panels = [...overlay.querySelectorAll('[data-apd-panel]')];
  const has = id => panels.some(p => p.dataset.apdPanel === id);
  const tabsWrap = overlay.querySelector('[data-apd-tabs-wrap]');
  const tabRow = overlay.querySelector('[data-apd-tabs]');
  let opener = null;

  // The tab row: an edge fades while more tabs are hidden past it.
  function updateTabEdges() {
    if (!tabRow || !tabsWrap) return;
    const max = tabRow.scrollWidth - tabRow.clientWidth;
    tabsWrap.toggleAttribute('data-more-left', tabRow.scrollLeft > 1);
    tabsWrap.toggleAttribute('data-more-right', max - tabRow.scrollLeft > 1);
  }
  if (tabRow) {
    tabRow.addEventListener('scroll', updateTabEdges, { passive: true });
    window.addEventListener('resize', updateTabEdges);
    // A mouse wheel scrolls the row sideways; the row never scrolls vertically.
    tabRow.addEventListener('wheel', event => {
      if (tabRow.scrollWidth <= tabRow.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      tabRow.scrollLeft += event.deltaY;
    }, { passive: false });
  }

  function show(id, focusTab) {
    if (!has(id)) return;
    panels.forEach(p => { p.hidden = p.dataset.apdPanel !== id; });
    tabs.forEach(t => {
      const on = t.dataset.apdTab === id;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      if (on && focusTab) t.focus();
      if (on && tabRow) t.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // the selected tab stays in view
    });
    updateTabEdges();
  }

  function open(id, from) {
    if (!has(id)) return;
    opener = from || document.activeElement;
    show(id, false);
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    show(id, false); // again, now that the row has a width: scroll to the tab, set the edges
    // Focus the plan's panel (no ring on open); Tab then reaches the tabs and the controls.
    const panel = panels.find(p => p.dataset.apdPanel === id);
    (panel || overlay.querySelector('[data-apd-close]')).focus({ preventScroll: true });
  }

  function close() {
    if (overlay.hidden) return;
    overlay.hidden = true;
    document.body.style.overflow = '';
    if (opener && document.contains(opener)) opener.focus();
    opener = null;
  }

  // Openers: "View pricing", "See plan pricing", and a click on a plan card outside its controls.
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-plan-pricing]');
    if (button) {
      event.preventDefault();
      open(button.dataset.planPricing, button);
      return;
    }
    const card = event.target.closest('[data-pricing-card]');
    if (card && !event.target.closest('a, button, input, select, textarea, details, summary, label')) {
      open(card.dataset.pricingCard, card.querySelector('[data-plan-pricing]'));
    }
  });

  overlay.querySelector('[data-apd-close]').addEventListener('click', close);

  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => show(tab.dataset.apdTab, true));
    tab.addEventListener('keydown', event => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      let next = null;
      if (step) next = tabs[(i + step + tabs.length) % tabs.length];
      else if (event.key === 'Home') next = tabs[0];
      else if (event.key === 'End') next = tabs[tabs.length - 1];
      if (!next) return;
      event.preventDefault();
      show(next.dataset.apdTab, true);
    });
  });

  // Esc closes; Tab stays inside the dialog.
  overlay.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); return; }
    if (event.key !== 'Tab') return;
    const focusable = [...dialog.querySelectorAll('button, [href], summary, [tabindex]:not([tabindex="-1"])')]
      .filter(el => !el.disabled && el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });

  // "Subscribe to …": the plan card's own action (checkout, subscribe, or sign in).
  overlay.querySelectorAll('[data-apd-subscribe]').forEach(button => button.addEventListener('click', () => {
    const card = document.getElementById('subscriptionCard-' + button.dataset.apdSubscribe);
    const action = card && card.querySelector('.position-relative button:not([disabled]), .position-relative a.dp-btn');
    opener = null;
    close();
    if (!card) return;
    if (action && action.tagName === 'A') {
      if (action.getAttribute('href')) window.location.href = action.href;
      return;
    }
    if (action) { action.click(); return; }
    // No action this user may take: show them the card.
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.remove('agent-plan-card--flash');
    void card.offsetWidth; // restart the highlight
    card.classList.add('agent-plan-card--flash');
  }));
})();
