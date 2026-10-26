// DOM verification; real owner/HTTP/signature contracts have separate tests.
// Reuse Backoffice's installed jsdom without adding a runtime package.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(resolve(process.argv[2] ?? '../discordia-backoffice', 'package.json'));
const { JSDOM } = require('jsdom');
const root = new URL('../observability/datadog-local/', import.meta.url);
const html = readFileSync(new URL('dashboard.html', root), 'utf8').replace('__SESSION__', 'temporary-iframe-session');
const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://127.0.0.1:18007/dash/local' });
const { window } = dom;
const day = Math.floor(Date.parse(new Date().toISOString().slice(0, 10)) / 1000);
const metrics = ['active_users_daily', 'servers_created_daily', 'messages_sent_daily'];
const snapshot = Object.fromEntries(metrics.map((name, index) => [
  `discordia.usage.${name}`, [{ timestamp: day - 14 * 86400, value: 3 }, { timestamp: day, value: index + 4 }],
]));
let nextRefresh;
let expired = false;
window.AbortSignal = AbortSignal;
window.setTimeout = callback => { nextRefresh = callback; };
window.fetch = async (url, options) => {
  assert.equal(url, '/api/metrics');
  assert.equal(options.headers.Authorization, 'Bearer temporary-iframe-session');
  return { status: expired ? 403 : 200, ok: !expired, json: async () => snapshot };
};
window.eval(readFileSync(new URL('dashboard.js', root), 'utf8'));
await new Promise(setImmediate);
assert.equal(window.document.querySelectorAll('svg[role="img"]').length, 3);
assert.equal(window.document.querySelectorAll('rect').length, 3);
assert.equal(window.document.querySelectorAll('details table').length, 3);
assert.equal(window.document.body.dataset.session, undefined);
const period = window.document.getElementById('period');
period.focus();
assert.equal(window.document.activeElement, period);
period.value = '30';
period.dispatchEvent(new window.Event('change'));
assert.equal(window.document.querySelectorAll('rect').length, 6);
assert.equal(window.document.querySelector('svg title').textContent.endsWith(': 3'), true);
expired = true;
await nextRefresh();
assert.match(window.document.getElementById('status').textContent, /Reload graphs/);
window.close();
console.log('Local Datadog graph DOM checks passed: SVGs, daily values, periods, focus and expiry.');
