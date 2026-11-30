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

// The agent page's Pricing section: the plan bar's drop-down shows one plan's prices at a time; a
// plan card's "See prices" opens the section on that plan, and "Subscribe to …" takes the reader to
// that plan's card. Every plan's prices are in the page already; this only shows and hides them.
(function () {
  'use strict';
  const section = document.querySelector('[data-agent-pricing]');
  if (!section) return;
  const select = section.querySelector('[data-plan-select]');
  const has = id => Boolean(select) && [...select.options].some(o => o.value === id);

  function show(id) {
    if (!has(id)) return;
    select.value = id;
    section.querySelectorAll('[data-plan]').forEach(el => { el.hidden = el.dataset.plan !== id; });
  }
  if (select) select.addEventListener('change', () => show(select.value));

  // A plan card's "See prices": the section, on that plan.
  document.querySelectorAll('[data-plan-prices]').forEach(link => link.addEventListener('click', event => {
    const id = link.dataset.planPrices;
    if (!has(id)) return;
    event.preventDefault();
    show(id);
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    select.focus({ preventScroll: true });
  }));

  // "Subscribe to …": that plan's card, highlighted for a moment, with its button focused.
  section.querySelectorAll('[data-plan-card]').forEach(link => link.addEventListener('click', event => {
    const card = document.getElementById('subscriptionCard-' + link.dataset.planCard);
    if (!card) return;
    event.preventDefault();
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.remove('agent-plan-card--flash');
    void card.offsetWidth; // restart the highlight
    card.classList.add('agent-plan-card--flash');
    const action = card.querySelector('.position-relative button:not([disabled]), .position-relative a.dp-btn');
    if (action) action.focus({ preventScroll: true });
  }));
})();
