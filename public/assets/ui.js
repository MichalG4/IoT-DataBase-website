// Shared DOM rendering helpers used by the dashboard and the admin panel.

import { fmtNumber } from './api.js';

const STATUS_TONES = { ACTIVE: 'ok', MAINTENANCE: 'warn', ERROR: 'bad', INACTIVE: 'neutral' };

export function badge(text, tone) {
  const el = document.createElement('span');
  el.className = `badge ${tone}`;
  el.textContent = text;
  return el;
}

export const statusBadge = (code, name) =>
  badge(name || code || 'Unknown', STATUS_TONES[code] ?? 'neutral');

export const withUnit = (value, unit) =>
  value === null || value === undefined ? '—' : `${fmtNumber(value, 2)}${unit ? ` ${unit}` : ''}`;

export function placeholder(text) {
  const el = document.createElement('p');
  el.className = 'placeholder';
  el.textContent = text;
  return el;
}

// Rebuilds a table inside `container`. A column returns either text or a Node.
export function renderTable(container, columns, rows, emptyText) {
  container.textContent = '';

  const table = document.createElement('table');
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const column of columns) {
    const th = document.createElement('th');
    th.textContent = column.label;
    headRow.append(th);
  }
  head.append(headRow);
  table.append(head);

  const body = document.createElement('tbody');
  if (rows.length === 0) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.className = 'empty';
    cell.colSpan = columns.length;
    cell.textContent = emptyText;
    row.append(cell);
    body.append(row);
  } else {
    for (const item of rows) {
      const row = document.createElement('tr');
      for (const column of columns) {
        const cell = document.createElement('td');
        const value = column.value(item);
        if (value instanceof Node) cell.append(value);
        else cell.textContent = value ?? '—';
        row.append(cell);
      }
      body.append(row);
    }
  }
  table.append(body);
  container.append(table);
}
