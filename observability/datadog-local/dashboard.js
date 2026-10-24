/* Render only the exported gauges. No external assets, browser storage or cookies. */
const session = document.body.dataset.session;
delete document.body.dataset.session;
const definitions = [
  ['discordia.usage.active_users_daily', 'Daily active users'],
  ['discordia.usage.servers_created_daily', 'Servers created per day'],
  ['discordia.usage.messages_sent_daily', 'Messages sent per day'],
];
let snapshot = {};
const period = document.getElementById('period');
const status = document.getElementById('status');
const graphs = document.getElementById('graphs');

function element(name, text, attributes = {}, svg = false) {
  const node = svg ? document.createElementNS('http://www.w3.org/2000/svg', name) : document.createElement(name);
  if (text !== null) node.textContent = text;
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

function draw() {
  const end = Math.floor(Date.parse(new Date().toISOString().slice(0, 10)) / 1000);
  const days = Number(period.value);
  const start = end - (days - 1) * 86400;
  const sections = definitions.map(([metric, title]) => {
    const section = element('section', null, { 'aria-label': title });
    section.append(element('h2', title));
    const rows = (snapshot[metric] ?? []).filter(point => point.timestamp >= start && point.timestamp <= end);
    if (!rows.length) {
      section.append(element('p', 'No exported tracking data for this period.'));
      return section;
    }
    const max = Math.max(1, ...rows.map(row => row.value));
    const svg = element('svg', null, { viewBox: '0 0 720 220', role: 'img', 'aria-label': `${title}, UTC daily values` }, true);
    svg.append(element('text', max.toLocaleString(), { x: 4, y: 16 }, true));
    svg.append(element('text', '0', { x: 4, y: 185 }, true));
    for (const point of rows) {
      const x = 55 + ((point.timestamp - start) / 86400) * (650 / days);
      const height = (point.value / max) * 150;
      const bar = element('rect', null, { x, y: 180 - Math.max(height, 2), width: Math.max(2, 650 / days - 3), height: Math.max(height, 2) }, true);
      bar.append(element('title', `${new Date(point.timestamp * 1000).toISOString().slice(0, 10)}: ${point.value}`, {}, true));
      svg.append(bar);
    }
    for (const [timestamp, x, anchor] of [[start, 55, 'start'], [end, 705, 'end']]) {
      svg.append(element('text', new Date(timestamp * 1000).toISOString().slice(0, 10), { x, y: 210, 'text-anchor': anchor }, true));
    }
    const details = element('details', null);
    details.append(element('summary', 'Daily values'));
    const table = element('table', null);
    const header = element('tr', null);
    header.append(element('th', 'UTC date', { scope: 'col' }), element('th', 'Count', { scope: 'col' }));
    table.append(header);
    for (const point of rows) {
      const row = element('tr', null);
      row.append(element('td', new Date(point.timestamp * 1000).toISOString().slice(0, 10)), element('td', String(point.value)));
      table.append(row);
    }
    details.append(table);
    section.append(svg, details);
    return section;
  });
  graphs.replaceChildren(...sections);
}

async function refresh() {
  try {
    const response = await fetch('/api/metrics', { headers: { Authorization: `Bearer ${session}` }, cache: 'no-store', signal: AbortSignal.timeout(3000) });
    if (response.status === 403) {
      status.textContent = 'Graph session expired. Use Reload graphs in Backoffice.';
      return;
    }
    if (!response.ok) throw new Error('Unavailable');
    snapshot = await response.json();
    draw();
    status.textContent = `Updated ${new Date().toISOString()}`;
  } catch {
    status.textContent = 'Local graphs are temporarily unavailable. Retrying…';
  }
  setTimeout(refresh, 5000);
}
period.addEventListener('change', draw);
void refresh();
