(function (global) {
  'use strict';

  // Keep empty when the site and its Vercel functions share the same origin.
  // When the frontend is hosted on GitHub Pages, set this to the Vercel API
  // deployment origin, for example: https://your-project.vercel.app
  const API_BASE_URL = '';

  function getUrl(path) {
    const normalizedPath = String(path || '').replace(/^\/+/, '');
    const base = String(API_BASE_URL || '').trim().replace(/\/+$/, '');
    return base ? `${base}/${normalizedPath}` : normalizedPath;
  }

  global.GTSofiaApi = Object.freeze({ getUrl });
})(window);
