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

  function formatPeriod(periods) {
    const validPeriods = (periods || []).filter(period => period && (period.start || period.end));
    if (!validPeriods.length) return 'Докато известието е активно от ЦГМ';

    const formatDate = timestamp => new Intl.DateTimeFormat('bg-BG', {
      timeZone: SOFIA_TIME_ZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(timestamp * 1000));

    return validPeriods.map(period => {
      if (period.start && period.end) {
        return `${formatDate(period.start)} – ${formatDate(period.end)}`;
      }
      if (period.start) return `От ${formatDate(period.start)}`;
      return `До ${formatDate(period.end)}`;
    }).join('; ');
  }

  function getStatusLabel(status) {
    return status === 'upcoming' ? 'Предстояща' : 'Активна';
  }

  function safeExternalUrl(value) {
    try {
      const url = new URL(String(value || ''), window.location.href);
      return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch (_) {
      return '';
    }
  }

  function getSeverityClass(alert) {
    const effect = Number(alert?.effect);
    const severity = Number(alert?.severity);
    if (severity >= 4 || effect === 1) return 'is-severe';
    if (severity === 3 || effect === 2 || effect === 3 || effect === 4 || effect === 9 || effect === 11) return 'is-warning';
    return 'is-info';
  }

  function lineIdentityHtml(line) {
    const renderer = window.GTSofiaLineIdentity;
    if (!renderer?.lineIdentityHtml) return escapeHtml(line?.number || '');
    return renderer.lineIdentityHtml(line);
  }

  function getAlertLines(alert) {
    return Array.isArray(alert?.routes) ? alert.routes : [];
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

    const count = document.getElementById('serviceAlertsCount');
    if (count) {
      count.textContent = alerts.length === 1
        ? '1 известие'
        : `${alerts.length} известия`;
      count.hidden = alerts.length === 0;
    }

    if (!alerts.length) {
      list.innerHTML = `
        <div class="service-alerts-empty">
          <span class="service-alerts-empty-icon" aria-hidden="true">✓</span>
          <strong>Няма активни или предстоящи промени</strong>
          <span>Към момента ЦГМ не публикува актуални известия.</span>
        </div>`;
      renderPagination(0, 1);
      return;
    }

    const startIndex = (homePage - 1) * PAGE_SIZE;
    const visibleAlerts = alerts.slice(startIndex, startIndex + PAGE_SIZE);

    list.innerHTML = visibleAlerts.map(alert => {
      const severityClass = getSeverityClass(alert);
      const routes = getAlertLines(alert);
      const routeMarkup = routes.length
        ? `<div class="service-alert-lines" aria-label="Засегнати линии">${routes.map(lineIdentityHtml).join('')}</div>`
        : '';
      const stopsMarkup = Array.isArray(alert.stops) && alert.stops.length
        ? `<p class="service-alert-stops"><strong>Засегнати спирки:</strong> ${alert.stops.map(stop => escapeHtml(stop.name)).join(', ')}</p>`
        : '';

      return `
        <article class="service-alert-card ${severityClass}">
          <div class="service-alert-card-topline">
            <span class="service-alert-effect">${escapeHtml(alert.effectLabel || 'Промяна в обслужването')}</span>
            <span class="service-alert-status ${alert.status === 'upcoming' ? 'is-upcoming' : ''}">${getStatusLabel(alert.status)}</span>
          </div>
          <h3>${escapeHtml(alert.header)}</h3>
          ${routeMarkup}
          ${alert.description ? `<p class="service-alert-description">${escapeHtml(alert.description)}</p>` : ''}
          ${stopsMarkup}
          <div class="service-alert-card-footer">
            <span>${escapeHtml(formatPeriod(alert.activePeriods))}</span>
            <button type="button" class="service-alert-details-button" data-service-alert-id="${escapeHtml(alert.id)}">Подробности</button>
          </div>
        </article>`;
    }).join('');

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
    dialog.setAttribute('aria-labelledby', 'serviceAlertDialogTitle');
    dialog.innerHTML = `
      <div class="service-alert-dialog-header">
        <div>
          <span class="home-section-kicker">ЦГМ · GTFS-Realtime</span>
          <h2 id="serviceAlertDialogTitle">Известие</h2>
        </div>
        <button type="button" class="service-alert-dialog-close" data-service-alert-close aria-label="Затвори">×</button>
      </div>
      <div class="service-alert-dialog-content" id="serviceAlertDialogContent"></div>
      <div class="service-alert-dialog-footer">
        <span>Източник: ЦГМ · Лиценз CC BY 4.0</span>
        <button type="button" class="service-alert-dialog-done" data-service-alert-close>Затвори</button>
      </div>`;
    document.body.appendChild(dialog);

    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close();
    });
    return dialog;
  }

  function openAlertsDialog(alertList, title = 'Известие') {
    if (!alertList?.length) return;
    const dialog = ensureDialog();
    const titleElement = dialog.querySelector('#serviceAlertDialogTitle');
    const content = dialog.querySelector('#serviceAlertDialogContent');
    titleElement.textContent = alertList.length === 1 ? alertList[0].header : title;

    content.innerHTML = alertList.map(alert => {
      const routes = getAlertLines(alert);
      const routeMarkup = routes.length
        ? `<div class="service-alert-lines">${routes.map(lineIdentityHtml).join('')}</div>`
        : '';
      const stopsMarkup = Array.isArray(alert.stops) && alert.stops.length
        ? `<div class="service-alert-dialog-stops"><strong>Засегнати спирки</strong><ul>${alert.stops.map(stop => `<li>${escapeHtml(stop.name)}</li>`).join('')}</ul></div>`
        : '';
      const sourceUrl = safeExternalUrl(alert.url);
      const linkMarkup = sourceUrl
        ? `<a class="service-alert-source-link" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">Допълнителна информация от ЦГМ ↗</a>`
        : '';

      return `
        <article class="service-alert-dialog-item ${getSeverityClass(alert)}">
          <div class="service-alert-card-topline">
            <span class="service-alert-effect">${escapeHtml(alert.effectLabel || 'Промяна в обслужването')}</span>
            <span class="service-alert-status ${alert.status === 'upcoming' ? 'is-upcoming' : ''}">${getStatusLabel(alert.status)}</span>
          </div>
          <h3>${escapeHtml(alert.header)}</h3>
          ${routeMarkup}
          ${alert.description ? `<p class="service-alert-description">${escapeHtml(alert.description)}</p>` : ''}
          ${stopsMarkup}
          <p class="service-alert-period"><strong>Период:</strong> ${escapeHtml(formatPeriod(alert.activePeriods))}</p>
          <p class="service-alert-cause"><strong>Причина:</strong> ${escapeHtml(alert.causeLabel || 'Не е посочена')}</p>
          ${linkMarkup}
        </article>`;
    }).join('');

    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  document.addEventListener('click', event => {
    const indicator = event.target.closest('.service-alert-indicator');
    if (indicator) {
      event.preventDefault();
      event.stopPropagation();
      const routeAlerts = alertsByRouteId.get(String(indicator.dataset.serviceAlertRoute)) || [];
      openAlertsDialog(routeAlerts, `Известия за линия ${indicator.dataset.lineNumber || ''}`.trim());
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
