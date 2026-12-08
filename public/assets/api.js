// Small shared helpers for the browser. Every page loads this as an ES module.

export const $ = (selector, root = document) => root.querySelector(selector);

// Calls the API and always returns { ok, status, data } instead of throwing.
export async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

// Loads the current user or redirects to the login page.
export async function guard() {
  const { ok, data } = await api('/api/me');
  if (!ok) {
    location.replace('/');
    throw new Error('Not signed in.');
  }
  return data;
}

const LOCALE = 'en-GB';
const dateFormat = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium' });
const dateTimeFormat = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });

export const fmtNumber = (value, digits = 1) => {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return new Intl.NumberFormat(LOCALE, { maximumFractionDigits: digits }).format(number);
};

export const fmtDate = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
};

export const fmtDateTime = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateTimeFormat.format(date);
};

// A date-only value such as "2026-12-08" must not shift by the local timezone.
export const fmtDay = (value) => {
  if (!value) return '—';
  const [year, month, day] = String(value).slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return String(value);
  return dateFormat.format(new Date(year, month - 1, day));
};

// PostgreSQL intervals arrive as "HH:MM:SS.ffffff" or "1 day 03:04:05".
export function parseInterval(value) {
  if (!value) return null;
  const match = String(value).match(
    /^(?:(-?\d+)\s+days?\s+)?(-?\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/,
  );
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  const total =
    Math.abs(Number(days) || 0) * 86400 +
    Math.abs(Number(hours) || 0) * 3600 +
    Number(minutes) * 60 +
    Number(seconds);
  return Number.isFinite(total) ? total : null;
}

export function fmtDuration(value) {
  const seconds = parseInterval(value);
  if (seconds === null) return '—';
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) return restMinutes ? `${hours} h ${restMinutes} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days} d ${restHours} h` : `${days} d`;
}
