import {
  $, api, guard, fmtDate, fmtDateTime, fmtDay, fmtDuration, fmtNumber,
} from './api.js';

const TABS = ['rooms', 'devices', 'conditions', 'statistics', 'health', 'occupancy'];
const STATUS_TONES = { ACTIVE: 'ok', MAINTENANCE: 'warn', ERROR: 'bad', INACTIVE: 'neutral' };

const state = { roomId: '', tab: 'rooms', loaded: new Set() };
const pending = new Map();

// --- Helpers ---------------------------------------------------------------

const roomQuery = () => (state.roomId ? `?roomId=${encodeURIComponent(state.roomId)}` : '');

async function get(path) {
  const res = await api(path);
  if (res.status === 401) {
    location.replace('/');
    throw new Error('Signed out.');
  }
  if (!res.ok) throw new Error(res.data?.error || `Request failed (${res.status}).`);
  return res.data;
}

function notice(tab, text, isError = false) {
  const el = $(`#notice-${tab}`);
  el.textContent = text;
  el.hidden = !text;
  el.classList.toggle('error', isError);
}

function badge(text, tone) {
  const el = document.createElement('span');
  el.className = `badge ${tone}`;
  el.textContent = text;
  return el;
}

const statusBadge = (code, name) =>
  badge(name || code || 'Unknown', STATUS_TONES[code] ?? 'neutral');

const withUnit = (value, unit) =>
  value === null || value === undefined ? '—' : `${fmtNumber(value, 2)}${unit ? ` ${unit}` : ''}`;

const countLabel = (count, singular, plural) => `${count} ${count === 1 ? singular : plural}`;

function placeholder(text) {
  const el = document.createElement('p');
  el.className = 'placeholder';
  el.textContent = text;
  return el;
}

function renderTable(container, columns, rows, emptyText) {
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

// --- Data loaders ----------------------------------------------------------

async function loadRoomOptions() {
  const { ok, data } = await api('/api/rooms');
  const select = $('#room-filter');
  select.textContent = '';
  select.append(new Option('All rooms', ''));
  if (ok) {
    for (const room of data) select.append(new Option(room.name, String(room.id)));
  }
  select.value = state.roomId;
  state.roomId = select.value;
}

async function loadRooms() {
  const rooms = await get(`/api/rooms${roomQuery()}`);
  const list = $('#rooms-list');
  list.textContent = '';

  if (rooms.length === 0) {
    list.append(placeholder('No rooms to show. Ask an administrator to assign rooms to your account.'));
    return;
  }

  for (const room of rooms) {
    const card = document.createElement('article');
    card.className = 'card';

    const title = document.createElement('h2');
    title.textContent = room.name;

    const meta = document.createElement('p');
    meta.className = 'muted small';
    const parts = [];
    if (room.areaM2 !== null && room.areaM2 !== undefined) parts.push(`${fmtNumber(room.areaM2, 1)} m²`);
    parts.push(countLabel(room.deviceCount, 'device', 'devices'));
    meta.textContent = parts.join(' · ');

    card.append(title, meta);
    if (room.description) {
      const text = document.createElement('p');
      text.className = 'card-text';
      text.textContent = room.description;
      card.append(text);
    }
    list.append(card);
  }
}

async function loadDevices() {
  const devices = await get(`/api/devices${roomQuery()}`);
  renderTable($('#devices-table'), [
    { label: 'Device', value: (row) => row.name },
    { label: 'Room', value: (row) => row.roomName || '—' },
    { label: 'Status', value: (row) => statusBadge(row.statusCode, row.statusName) },
    { label: 'Installed', value: (row) => fmtDate(row.installedAt) },
    { label: 'Last seen', value: (row) => fmtDateTime(row.lastSeenAt) },
  ], devices, 'No devices in the selected rooms.');
}

async function loadConditions() {
  const rows = await get(`/api/views/current-conditions${roomQuery()}`);
  renderTable($('#conditions-table'), [
    { label: 'Room', value: (row) => row.room_name },
    { label: 'Sensor', value: (row) => row.sensor_type_name },
    { label: 'Value', value: (row) => withUnit(row.value, row.unit) },
    { label: 'Measured', value: (row) => fmtDateTime(row.measured_at) },
    { label: 'Age', value: (row) => fmtDuration(row.measurement_age) },
  ], rows, 'No measurements yet.');
}

function fillSensorTypeOptions(rows) {
  const select = $('#stat-type');
  const current = select.value;
  select.textContent = '';
  select.append(new Option('All types', ''));

  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.sensor_type_id)) continue;
    seen.add(row.sensor_type_id);
    select.append(new Option(row.sensor_type_name || `Type ${row.sensor_type_id}`, String(row.sensor_type_id)));
  }
  select.value = current;
}

async function loadStatistics() {
  const params = new URLSearchParams();
  if (state.roomId) params.set('roomId', state.roomId);
  const type = $('#stat-type').value;
  if (type) params.set('sensorTypeId', type);
  if ($('#stat-from').value) params.set('from', $('#stat-from').value);
  if ($('#stat-to').value) params.set('to', $('#stat-to').value);

  const rows = await get(`/api/views/daily-statistics?${params}`);
  if (!type) fillSensorTypeOptions(rows);

  renderTable($('#statistics-table'), [
    { label: 'Day', value: (row) => fmtDay(row.day) },
    { label: 'Sensor', value: (row) => row.sensor_type_name },
    { label: 'Samples', value: (row) => fmtNumber(row.sample_count, 0) },
    { label: 'Average', value: (row) => withUnit(row.avg_value, row.unit) },
    { label: 'Min', value: (row) => withUnit(row.min_value, row.unit) },
    { label: 'Max', value: (row) => withUnit(row.max_value, row.unit) },
  ], rows, 'No measurements in the selected range.');
}

async function loadHealth() {
  const rows = await get(`/api/views/device-health${roomQuery()}`);
  renderTable($('#health-table'), [
    { label: 'Device', value: (row) => row.device_name },
    { label: 'Room', value: (row) => row.room_name },
    { label: 'Status', value: (row) => statusBadge(row.status_code, row.status_name) },
    { label: 'Connection', value: (row) => (row.is_online ? badge('Online', 'ok') : badge('Offline', 'bad')) },
    { label: 'Last contact', value: (row) => (row.last_seen_at ? `${fmtDuration(row.time_since_seen)} ago` : 'Never') },
    { label: 'Sensors', value: (row) => `${row.active_sensor_count} / ${row.sensor_count}` },
  ], rows, 'No devices.');
}

async function loadOccupancy() {
  const rows = await get(`/api/views/room-occupancy${roomQuery()}`);
  renderTable($('#occupancy-table'), [
    { label: 'Room', value: (row) => row.room_name },
    { label: 'State', value: (row) => (row.is_occupied ? badge('Occupied', 'ok') : badge('Free', 'neutral')) },
    { label: 'Since', value: (row) => fmtDateTime(row.started_at) },
    { label: 'For', value: (row) => fmtDuration(row.occupied_for) },
  ], rows, 'No rooms.');
}

const LOADERS = {
  rooms: loadRooms,
  devices: loadDevices,
  conditions: loadConditions,
  statistics: loadStatistics,
  health: loadHealth,
  occupancy: loadOccupancy,
};

// --- Navigation and wiring -------------------------------------------------

function setTab(name) {
  state.tab = name;
  for (const tab of TABS) {
    $(`#tab-${tab}`).setAttribute('aria-selected', String(tab === name));
    $(`#panel-${tab}`).hidden = tab !== name;
  }
  loadTab(name);
}

async function loadTab(name, force = false) {
  if (!force && state.loaded.has(name)) return;

  // A slow response must not overwrite the result of a newer request.
  const requestId = (pending.get(name) ?? 0) + 1;
  pending.set(name, requestId);

  notice(name, 'Loading…');
  try {
    await LOADERS[name]();
    if (pending.get(name) !== requestId) return;
    state.loaded.add(name);
    notice(name, '');
  } catch (error) {
    if (pending.get(name) !== requestId) return;
    state.loaded.delete(name);
    notice(name, error.message || 'Could not load data.', true);
  }
}

function localDay(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

async function boot() {
  const me = await guard();
  $('#who').textContent = me.fullName || me.email;
  const role = $('#role-badge');
  role.textContent = me.role;
  role.className = `badge ${me.role === 'admin' ? 'neutral' : 'ok'}`;

  const now = new Date();
  $('#stat-to').value = localDay(now);
  const from = new Date(now);
  from.setDate(from.getDate() - 29);
  $('#stat-from').value = localDay(from);

  await loadRoomOptions();
  setTab('rooms');
}

for (const tab of TABS) {
  $(`#tab-${tab}`).addEventListener('click', () => setTab(tab));
}

$('#refresh').addEventListener('click', async () => {
  await loadRoomOptions();
  loadTab(state.tab, true);
});

$('#room-filter').addEventListener('change', (event) => {
  state.roomId = event.target.value;
  state.loaded.clear();
  loadTab(state.tab, true);
});

for (const id of ['stat-type', 'stat-from', 'stat-to']) {
  $(`#${id}`).addEventListener('change', () => loadTab('statistics', true));
}

$('#logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' });
  location.replace('/');
});

boot().catch(() => {
  // guard() already redirected on a missing session.
});
