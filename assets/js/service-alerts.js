(() => {
  'use strict';

  const API_URL = window.GTSofiaApi?.getUrl('api/service-alerts') || 'api/service-alerts';
  const REFRESH_MS = 60_000;
  const PAGE_SIZE = 5;
  const SOFIA_TIME_ZONE = 'Europe/Sofia';

  let alerts = [];
  let alertsById = new Map();
  let alertsByRouteId = new Map();
  let lastUpdatedAt = null;
  let refreshTimer = null;
  let homePage = 1;
  let requestInFlight = false;

  const escapeHtml = value => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');

  function formatDateTime(timestamp) {
    const numericTimestamp = Number(timestamp);
    if (!Number.isFinite(numericTimestamp)) return '—';

    return new Intl.DateTimeFormat('bg-BG', {
      timeZone: SOFIA_TIME_ZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(numericTimestamp * 1000));
  }

  function getPeriodValues(periods, field) {
    const values = [];
    const seen = new Set();

    for (const period of Array.isArray(periods) ? periods : []) {
      const timestamp = period?.[field];
      if (timestamp === null || timestamp === undefined || timestamp === '') continue;
      const key = String(timestamp);
      if (seen.has(key)) continue;
      seen.add(key);
      values.push(formatDateTime(timestamp));
    }

    return values.length ? values : ['—'];
  }

  function renderPeriodCell(periods, field) {
    return getPeriodValues(periods, field)
      .map(value => `<span class="service-alert-date-value">${escapeHtml(value)}</span>`)
      .join('');
  }

  function renderDialogPeriods(periods, field) {
    return getPeriodValues(periods, field)
      .map(value => `<span>${escapeHtml(value)}</span>`)
      .join('<br>');
  }

  function getAlertLines(alert) {
    return Array.isArray(alert?.routes) ? alert.routes : [];
  }

  function groupRoutesByTransport(routes) {
    const groups = new Map();

    for (const line of Array.isArray(routes) ? routes : []) {
      // Keep icon variants separate (for example, regular and night buses),
      // so every displayed group has exactly one correct transport icon.
      const type = String(line?.type || 'other');
      const icon = String(line?.icon || '');
      const key = `${type}|${icon}`;
      if (!groups.has(key)) groups.set(key, { type, icon, lines: [] });
      groups.get(key).lines.push(line);
    }

    return [...groups.values()];
  }

  function lineIconHtml(line) {
    const renderer = window.GTSofiaLineIdentity;
    return renderer?.lineIconHtml ? renderer.lineIconHtml(line) : '';
  }

  function linePillHtml(line) {
    const renderer = window.GTSofiaLineIdentity;
    if (renderer?.linePillHtml) return renderer.linePillHtml(line);
    return `<span class="schedule-line-pill">${escapeHtml(line?.number || '—')}</span>`;
  }

  function renderGroupedLines(routes, options = {}) {
    const groups = groupRoutesByTransport(routes);
    if (!groups.length) return '';

    return groups.map(group => {
      const icon = lineIconHtml(group.lines[0]);
      const pills = group.lines.map(line => {
        const pill = linePillHtml(line);
        if (!options.clickable) {
          return `<span class="service-alert-static-line">${pill}</span>`;
        }

        const alertId = escapeHtml(options.alertId || '');
        const number = escapeHtml(line?.number || 'линия');
        return `
          <button
            type="button"
            class="service-alert-home-line-button"
            data-service-alert-id="${alertId}"
            aria-label="Отвори известието за линия ${number}"
            title="Отвори известието за линия ${number}"
          >${pill}</button>`;
      }).join('');

      return `
        <div class="service-alert-transport-row">
          ${icon}
          <div class="service-alert-route-pills">${pills}</div>
        </div>`;
    }).join('');
  }

  function indexAlerts(data) {
    alerts = Array.isArray(data?.alerts) ? data.alerts : [];
    alertsById = new Map(alerts.map(alert => [String(alert.id), alert]));
    alertsByRouteId = new Map();

    for (const alert of alerts) {
      if (alert.status !== 'active') continue;
      for (const routeId of alert.routeIds || []) {
        const key = String(routeId);
        if (!alertsByRouteId.has(key)) alertsByRouteId.set(key, []);
        alertsByRouteId.get(key).push(alert);
      }
    }

    lastUpdatedAt = data?.updatedAt || new Date().toISOString();
    renderHomeAlerts();
    applyLineIndicators();
    document.dispatchEvent(new CustomEvent('gtsofia:service-alerts-updated', {
      detail: { count: alerts.length, updatedAt: lastUpdatedAt }
    }));
  }

  async function loadAlerts(options = {}) {
    if (requestInFlight) return;
    requestInFlight = true;

    const url = options.forceRefresh
      ? `${API_URL}?refresh=1`
      : API_URL;

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      let data = null;
      try {
        data = await response.json();
      } catch (_) {
        throw new Error('Сървърът върна невалиден отговор.');
      }
      if (!response.ok || data?.status !== 'ok') {
        throw new Error(data?.error || 'Известията временно не са достъпни.');
      }
      indexAlerts(data);
    } catch (error) {
      console.error('Неуспешно зареждане на известията:', error);
      showHomeError(error.message);
    } finally {
      requestInFlight = false;
    }
  }

  function renderHomeAlerts() {
    const list = document.getElementById('homeServiceAlertsList');
    if (!list) return;

    const totalPages = Math.max(1, Math.ceil(alerts.length / PAGE_SIZE));
    homePage = Math.min(Math.max(1, homePage), totalPages);

    if (!alerts.length) {
      list.innerHTML = `
        <div class="service-alerts-empty">
          <strong>Няма активни или предстоящи промени</strong>
        </div>`;
      renderPagination(0, 1);
      return;
    }

    const startIndex = (homePage - 1) * PAGE_SIZE;
    const visibleAlerts = alerts.slice(startIndex, startIndex + PAGE_SIZE);

    const rows = visibleAlerts.map(alert => {
      const routeMarkup = renderGroupedLines(getAlertLines(alert), {
        clickable: true,
        alertId: alert.id
      });
      const linesMarkup = routeMarkup
        ? `<div class="service-alert-transport-groups">${routeMarkup}</div>`
        : `<button type="button" class="service-alert-home-general-button" data-service-alert-id="${escapeHtml(alert.id)}" aria-label="Отвори общо известие" title="Отвори общо известие">⚠</button>`;

      return `
        <tr>
          <td class="service-alert-start-cell">${renderPeriodCell(alert.activePeriods, 'start')}</td>
          <td class="service-alert-end-cell">${renderPeriodCell(alert.activePeriods, 'end')}</td>
          <td class="service-alert-lines-cell">${linesMarkup}</td>
        </tr>`;
    }).join('');

    list.innerHTML = `
      <div class="service-alert-table-wrap">
        <table class="service-alert-table">
          <thead>
            <tr>
              <th scope="col">В сила от</th>
              <th scope="col">В сила до</th>
              <th scope="col">Променени линии</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;

    renderPagination(alerts.length, totalPages);
  }

  function renderPagination(total, totalPages) {
    const pagination = document.getElementById('serviceAlertsPagination');
    if (!pagination) return;
    if (total <= PAGE_SIZE) {
      pagination.hidden = true;
      pagination.innerHTML = '';
      return;
    }

    pagination.hidden = false;
    const pageButtons = Array.from({ length: totalPages }, (_, index) => {
      const page = index + 1;
      return `<button type="button" class="service-alert-page-button${page === homePage ? ' is-active' : ''}" data-service-alert-page="${page}" aria-current="${page === homePage ? 'page' : 'false'}">${page}</button>`;
    }).join('');

    pagination.innerHTML = `
      <button type="button" class="service-alert-page-arrow" data-service-alert-page="${homePage - 1}" ${homePage <= 1 ? 'disabled' : ''} aria-label="Предишна страница">‹</button>
      <div class="service-alert-page-numbers">${pageButtons}</div>
      <button type="button" class="service-alert-page-arrow" data-service-alert-page="${homePage + 1}" ${homePage >= totalPages ? 'disabled' : ''} aria-label="Следваща страница">›</button>
    `;
  }

  function showHomeError(message) {
    const list = document.getElementById('homeServiceAlertsList');
    if (!list || alerts.length) return;
    list.innerHTML = `
      <div class="service-alerts-error">
        <strong>Известията не могат да бъдат заредени.</strong>
        <span>${escapeHtml(message || 'Опитай отново след малко.')}</span>
        <button type="button" class="service-alert-retry" data-service-alert-retry>Опитай отново</button>
      </div>`;
  }

  function applyLineIndicators() {
    if (!document.body.classList.contains('service-alert-line-indicators')) return;

    document.querySelectorAll('.schedule-line-identity[data-route-id]').forEach(identity => {
      const routeId = identity.dataset.routeId;
      const matchingAlerts = alertsByRouteId.get(String(routeId)) || [];
      const optionWrap = identity.closest('.schedule-line-option-line-wrap');
      const indicatorHost = optionWrap || identity;
      const existing = indicatorHost.querySelector('.service-alert-indicator');

      if (!matchingAlerts.length) {
        existing?.remove();
        return;
      }

      if (existing) {
        existing.setAttribute('aria-label', indicatorLabel(matchingAlerts));
        existing.title = indicatorLabel(matchingAlerts);
        existing.dataset.alertCount = String(matchingAlerts.length);
        return;
      }

      const lineNumber = identity.querySelector('.schedule-line-pill')?.textContent?.trim() || '';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'service-alert-indicator';
      button.dataset.serviceAlertRoute = String(routeId);
      button.dataset.alertCount = String(matchingAlerts.length);
      button.setAttribute('aria-label', indicatorLabel(matchingAlerts));
      button.title = indicatorLabel(matchingAlerts);
      button.innerHTML = '<span aria-hidden="true">⚠</span>';
      if (lineNumber) button.dataset.lineNumber = lineNumber;
      indicatorHost.appendChild(button);
    });
  }

  function observeLineIdentityChanges() {
    if (!document.body || typeof MutationObserver !== 'function') return;

    const observer = new MutationObserver(records => {
      const hasNewLineIdentity = records.some(record =>
        [...record.addedNodes].some(node => {
          if (node.nodeType !== Node.ELEMENT_NODE) return false;
          return node.matches?.('.schedule-line-identity[data-route-id]')
            || !!node.querySelector?.('.schedule-line-identity[data-route-id]');
        })
      );
      if (hasNewLineIdentity) applyLineIndicators();
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  function indicatorLabel(matchingAlerts) {
    return matchingAlerts.length === 1
      ? `Има активно известие за линията: ${matchingAlerts[0].header}`
      : `Има ${matchingAlerts.length} активни известия за тази линия`;
  }

  function ensureDialog() {
    let dialog = document.getElementById('serviceAlertDialog');
    if (dialog) return dialog;

    dialog = document.createElement('dialog');
    dialog.id = 'serviceAlertDialog';
    dialog.className = 'service-alert-dialog';
    dialog.setAttribute('aria-label', 'Известие за промяна в движението');
    dialog.innerHTML = `
      <button type="button" class="service-alert-dialog-close" data-service-alert-close aria-label="Затвори">×</button>
      <div class="service-alert-dialog-content" id="serviceAlertDialogContent"></div>`;
    document.body.appendChild(dialog);

    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close();
    });
    return dialog;
  }

  function renderDialogAlert(alert) {
    const routesMarkup = renderGroupedLines(getAlertLines(alert));
    const messageMarkup = `
      <div class="service-alert-message">
        ${alert.header ? `<h2>${escapeHtml(alert.header)}</h2>` : ''}
        ${alert.description ? `<p>${escapeHtml(alert.description)}</p>` : ''}
      </div>`;

    const periodsMarkup = `
      <div class="service-alert-dialog-periods">
        <div><span>В сила от</span><strong>${renderDialogPeriods(alert.activePeriods, 'start')}</strong></div>
        <div><span>В сила до</span><strong>${renderDialogPeriods(alert.activePeriods, 'end')}</strong></div>
      </div>`;

    return `
      <section class="service-alert-dialog-item">
        ${routesMarkup ? `<div class="service-alert-dialog-lines">${routesMarkup}</div>` : ''}
        ${messageMarkup}
        ${periodsMarkup}
      </section>`;
  }

  function openAlertsDialog(alertList) {
    if (!alertList?.length) return;
    const dialog = ensureDialog();
    const content = dialog.querySelector('#serviceAlertDialogContent');
    content.innerHTML = alertList.map(renderDialogAlert).join('');

    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  document.addEventListener('click', event => {
    const indicator = event.target.closest('.service-alert-indicator');
    if (indicator) {
      event.preventDefault();
      event.stopPropagation();
      const routeAlerts = alertsByRouteId.get(String(indicator.dataset.serviceAlertRoute)) || [];
      openAlertsDialog(routeAlerts);
      return;
    }

    const details = event.target.closest('[data-service-alert-id]');
    if (details) {
      const alert = alertsById.get(String(details.dataset.serviceAlertId));
      if (alert) openAlertsDialog([alert]);
      return;
    }

    const pageButton = event.target.closest('[data-service-alert-page]');
    if (pageButton && !pageButton.disabled) {
      const nextPage = Number(pageButton.dataset.serviceAlertPage);
      const totalPages = Math.max(1, Math.ceil(alerts.length / PAGE_SIZE));
      if (Number.isInteger(nextPage) && nextPage >= 1 && nextPage <= totalPages) {
        homePage = nextPage;
        renderHomeAlerts();
      }
      return;
    }

    if (event.target.closest('[data-service-alert-retry]')) {
      loadAlerts({ forceRefresh: true });
      return;
    }

    if (event.target.closest('[data-service-alert-close]')) {
      document.getElementById('serviceAlertDialog')?.close();
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('homeServiceAlertsList')) {
      const list = document.getElementById('homeServiceAlertsList');
      list.innerHTML = '<div class="service-alerts-loading">Зареждане на известията от ЦГМ…</div>';
    }

    observeLineIdentityChanges();
    loadAlerts();
    refreshTimer = window.setInterval(() => {
      if (!document.hidden) loadAlerts();
    }, REFRESH_MS);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (!lastUpdatedAt || Date.now() - Date.parse(lastUpdatedAt) >= REFRESH_MS)) {
      loadAlerts();
    }
  });

  window.GTSofiaServiceAlerts = Object.freeze({
    getAlerts: () => alerts.slice(),
    getAlertsForRoute: routeId => (alertsByRouteId.get(String(routeId)) || []).slice(),
    refresh: () => loadAlerts({ forceRefresh: true }),
    getLastUpdatedAt: () => lastUpdatedAt
  });
})();
