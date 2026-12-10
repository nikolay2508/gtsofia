(function (global) {
  'use strict';

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  // Shared rendering for every line shown in GTSofia. Keep this as the single
  // source of truth for the transport icon + coloured line pill combination.
  function linePillHtml(line = {}) {
    const variantClass = line.type === 'metro'
      ? ' metro'
      : (line.subtype === 'night' ? ' night' : '');
    const background = escapeHtml(line.color || '#BE1E2D');
    const foreground = escapeHtml(line.textColor || '#FFFFFF');

    return `
      <span
        class="schedule-line-pill${variantClass}"
        style="--line-color:${background};--line-text-color:${foreground};background:${background};color:${foreground}"
      >
        ${escapeHtml(line.number || '—')}
      </span>`;
  }

  function lineIconHtml(line = {}) {
    if (!line.icon) return '';

    return `
      <span class="schedule-line-icon">
        <img src="${escapeHtml(line.icon)}" alt="" aria-hidden="true" />
      </span>`;
  }

  function lineIdentityHtml(line = {}) {
    const routeId = escapeHtml(line.id || line.route_id || '');

    return `
      <span class="schedule-line-identity"${routeId ? ` data-route-id="${routeId}"` : ''}>
        ${lineIconHtml(line)}
        ${linePillHtml(line)}
      </span>`;
  }

  global.GTSofiaLineIdentity = Object.freeze({
    escapeHtml,
    lineIconHtml,
    linePillHtml,
    lineIdentityHtml
  });
})(window);
