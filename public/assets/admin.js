import { $, api, guard, fmtDateTime, fmtNumber } from './api.js';
import { renderTable, statusBadge } from './ui.js';

const TABS = ['rooms', 'devices', 'access'];

const state = {
  rooms: [],
  devices: [],
  statuses: [],
  users: [],
  assignments: new Map(),
  roomEditId: null,
  deviceEditId: null,
  assignUserId: null,
};

// --- Shared helpers --------------------------------------------------------

async function get(path) {
  const res = await api(path);
  if (res.status === 401) {
    location.replace('/');
    throw new Error('Signed out.');
  }
  if (!res.ok) throw new Error(res.data?.error || `Request failed (${res.status}).`);
  return res.data;
}

const errorFrom = (res) => res.data?.error || `Request failed (${res.status}).`;

function showError(id, message) {
  const el = $(`#${id}`);
  el.textContent = message;
  el.hidden = !message;
}

async function withNotice(tab, fn) {
  const el = $(`#notice-${tab}`);
  el.textContent = '';
  el.hidden = true;
  el.classList.remove('error');
  try {
    await fn();
  } catch (error) {
    el.textContent = error.message || 'Could not load data.';
    el.classList.add('error');
    el.hidden = false;
  }
}

function actionButton(label, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn-small ghost';
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

function actions(...buttons) {
  const wrap = document.createElement('div');
  wrap.className = 'actions';
  wrap.append(...buttons);
  return wrap;
}

async function reloadAll() {
  await Promise.all([
    withNotice('rooms', loadRooms),
    withNotice('devices', loadDevices),
    withNotice('access', loadUsers),
  ]);
}

// --- Rooms -----------------------------------------------------------------

async function loadRooms() {
  state.rooms = await get('/api/rooms');
  renderDeviceFormOptions();
  renderRooms();
}

function renderRooms() {
  renderTable($('#rooms-table'), [
    { label: 'Room', value: (room) => room.name },
    { label: 'Area', value: (room) => (room.areaM2 === null || room.areaM2 === undefined ? '—' : `${fmtNumber(room.areaM2, 1)} m²`) },
    { label: 'Devices', value: (room) => String(room.deviceCount) },
    { label: 'Description', value: (room) => room.description || '—' },
    {
      label: 'Actions',
      value: (room) => actions(
        actionButton('Edit', () => startRoomEdit(room)),
        actionButton('Delete', () => deleteRoom(room)),
      ),
    },
  ], state.rooms, 'No rooms yet. Add the first one above.');
}

function startRoomEdit(room) {
  state.roomEditId = room.id;
  $('#room-name').value = room.name;
  $('#room-description').value = room.description || '';
  $('#room-area').value = room.areaM2 ?? '';
  $('#room-form-title').textContent = `Edit room: ${room.name}`;
  $('#room-submit').textContent = 'Save changes';
  $('#room-cancel').hidden = false;
  showError('room-error', '');
}

function resetRoomForm() {
  state.roomEditId = null;
  $('#room-name').value = '';
  $('#room-description').value = '';
  $('#room-area').value = '';
  $('#room-form-title').textContent = 'Add room';
  $('#room-submit').textContent = 'Add room';
  $('#room-cancel').hidden = true;
  showError('room-error', '');
}

async function deleteRoom(room) {
  if (!window.confirm(`Delete room "${room.name}"?`)) return;

  showError('room-error', '');
  const res = await api(`/api/rooms/${room.id}`, { method: 'DELETE' });
  if (!res.ok) {
    showError('room-error', errorFrom(res));
    return;
  }
  if (state.roomEditId === room.id) resetRoomForm();
  closeAssignments();
  await reloadAll();
}

$('#room-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  showError('room-error', '');

  const editing = state.roomEditId;
  const area = $('#room-area').value;
  const body = {
    name: $('#room-name').value,
    description: $('#room-description').value,
    area_m2: area === '' ? null : Number(area),
  };

  const button = $('#room-submit');
  button.disabled = true;
  const res = await api(editing ? `/api/rooms/${editing}` : '/api/rooms', {
    method: editing ? 'PATCH' : 'POST',
    body,
  });
  button.disabled = false;

  if (!res.ok) {
    showError('room-error', errorFrom(res));
    return;
  }
  resetRoomForm();
  await reloadAll();
});

$('#room-cancel').addEventListener('click', resetRoomForm);

// --- Devices ---------------------------------------------------------------

async function loadLookups() {
  const data = await get('/api/lookups');
  state.statuses = data.statuses ?? [];
  renderDeviceFormOptions();
}

function renderDeviceFormOptions() {
  const roomSelect = $('#device-room');
  const previousRoom = roomSelect.value;
  roomSelect.textContent = '';
  roomSelect.append(new Option('Select a room…', ''));
  for (const room of state.rooms) {
    roomSelect.append(new Option(room.name, String(room.id)));
  }
  roomSelect.value = previousRoom;

  const statusSelect = $('#device-status');
  const previousStatus = statusSelect.value || 'ACTIVE';
  statusSelect.textContent = '';
  for (const status of state.statuses) {
    statusSelect.append(new Option(status.name, status.code));
  }
  const codes = state.statuses.map((status) => status.code);
  statusSelect.value = codes.includes(previousStatus) ? previousStatus : codes[0] ?? '';
}

async function loadDevices() {
  state.devices = await get('/api/devices');
  renderDevices();
}

function renderDevices() {
  renderTable($('#devices-table'), [
    { label: 'Device', value: (device) => device.name },
    { label: 'Room', value: (device) => device.roomName || '—' },
    { label: 'Status', value: (device) => statusBadge(device.statusCode, device.statusName) },
    { label: 'MAC', value: (device) => device.macAddress || '—' },
    { label: 'Last seen', value: (device) => fmtDateTime(device.lastSeenAt) },
    {
      label: 'Actions',
      value: (device) => actions(
        actionButton('Edit', () => startDeviceEdit(device)),
        actionButton('Delete', () => deleteDevice(device)),
      ),
    },
  ], state.devices, 'No devices yet. Add the first one above.');
}

function startDeviceEdit(device) {
  state.deviceEditId = device.id;
  $('#device-name').value = device.name;
  $('#device-room').value = String(device.roomId);
  $('#device-status').value = device.statusCode || '';
  $('#device-mac').value = device.macAddress || '';
  $('#device-form-title').textContent = `Edit device: ${device.name}`;
  $('#device-submit').textContent = 'Save changes';
  $('#device-cancel').hidden = false;
  showError('device-error', '');
}

function resetDeviceForm() {
  state.deviceEditId = null;
  $('#device-name').value = '';
  $('#device-mac').value = '';
  $('#device-room').value = '';
  $('#device-status').value =
    state.statuses.find((status) => status.code === 'ACTIVE')?.code ?? state.statuses[0]?.code ?? '';
  $('#device-form-title').textContent = 'Add device';
  $('#device-submit').textContent = 'Add device';
  $('#device-cancel').hidden = true;
  showError('device-error', '');
}

async function deleteDevice(device) {
  if (!window.confirm(`Delete device "${device.name}"?`)) return;

  showError('device-error', '');
  const res = await api(`/api/devices/${device.id}`, { method: 'DELETE' });
  if (!res.ok) {
    showError('device-error', errorFrom(res));
    return;
  }
  if (state.deviceEditId === device.id) resetDeviceForm();
  await reloadAll();
}

$('#device-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  showError('device-error', '');

  const roomId = $('#device-room').value;
  if (!roomId) {
    showError('device-error', 'Choose a room for the device.');
    return;
  }

  const editing = state.deviceEditId;
  const body = {
    name: $('#device-name').value,
    room_id: Number(roomId),
    status_code: $('#device-status').value,
    mac_address: $('#device-mac').value,
  };

  const button = $('#device-submit');
  button.disabled = true;
  const res = await api(editing ? `/api/devices/${editing}` : '/api/devices', {
    method: editing ? 'PATCH' : 'POST',
    body,
  });
  button.disabled = false;

  if (!res.ok) {
    showError('device-error', errorFrom(res));
    return;
  }
  resetDeviceForm();
  await reloadAll();
});

$('#device-cancel').addEventListener('click', resetDeviceForm);

// --- Users and room assignments -------------------------------------------

async function loadUsers() {
  const users = await get('/api/users');
  const viewers = users.filter((user) => user.role === 'viewer');
  const assignments = await Promise.all(
    viewers.map((user) => get(`/api/users/${user.id}/rooms`)),
  );

  state.users = users;
  state.assignments = new Map();
  viewers.forEach((user, index) => state.assignments.set(user.id, assignments[index]));
  renderUsers();
}

function renderUsers() {
  renderTable($('#users-table'), [
    { label: 'Email', value: (user) => user.email },
    { label: 'Name', value: (user) => user.fullName || '—' },
    { label: 'Role', value: (user) => user.roleName || user.role },
    {
      label: 'Rooms',
      value: (user) => (user.role === 'admin' ? 'All rooms' : String(state.assignments.get(user.id)?.length ?? 0)),
    },
    {
      label: 'Actions',
      value: (user) => (user.role === 'viewer' ? actionButton('Manage rooms', () => openAssignments(user)) : '—'),
    },
  ], state.users, 'No users.');
}

async function openAssignments(user) {
  showError('assign-error', '');

  let assigned;
  try {
    assigned = await get(`/api/users/${user.id}/rooms`);
  } catch (error) {
    showError('assign-error', error.message);
    return;
  }

  state.assignUserId = user.id;
  state.assignments.set(user.id, assigned);
  const checked = new Set(assigned.map((row) => row.roomId));

  const list = $('#assign-rooms');
  list.textContent = '';
  for (const room of state.rooms) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = String(room.id);
    input.checked = checked.has(room.id);
    const text = document.createElement('span');
    text.textContent = room.name;
    label.append(input, text);
    list.append(label);
  }

  $('#assign-user').textContent = user.email;
  $('#assignment-panel').hidden = false;
  const panel = $('#assignment-panel');
  if (typeof panel.scrollIntoView === 'function') {
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function closeAssignments() {
  state.assignUserId = null;
  $('#assignment-panel').hidden = true;
  $('#assign-rooms').textContent = '';
  $('#assign-user').textContent = '';
  showError('assign-error', '');
}

$('#assign-save').addEventListener('click', async () => {
  if (state.assignUserId === null) return;
  showError('assign-error', '');

  const roomIds = [...$('#assign-rooms').querySelectorAll('input')]
    .filter((input) => input.checked)
    .map((input) => Number(input.value));

  const button = $('#assign-save');
  button.disabled = true;
  const res = await api(`/api/users/${state.assignUserId}/rooms`, {
    method: 'PUT',
    body: { roomIds },
  });
  button.disabled = false;

  if (!res.ok) {
    showError('assign-error', errorFrom(res));
    return;
  }
  closeAssignments();
  await withNotice('access', loadUsers);
});

$('#assign-cancel').addEventListener('click', closeAssignments);

// --- Navigation and boot ---------------------------------------------------

function setTab(name) {
  for (const tab of TABS) {
    $(`#tab-${tab}`).setAttribute('aria-selected', String(tab === name));
    $(`#panel-${tab}`).hidden = tab !== name;
  }
}

for (const tab of TABS) {
  $(`#tab-${tab}`).addEventListener('click', () => setTab(tab));
}

$('#logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' });
  location.replace('/');
});

async function boot() {
  const me = await guard();
  if (me.role !== 'admin') {
    location.replace('/dashboard');
    return;
  }

  $('#who').textContent = me.fullName || me.email;
  const role = $('#role-badge');
  role.textContent = me.role;
  role.className = 'badge neutral';

  try {
    await loadLookups();
  } catch (error) {
    console.error(error);
  }

  await Promise.all([
    withNotice('rooms', loadRooms),
    withNotice('devices', loadDevices),
    withNotice('access', loadUsers),
  ]);
}

boot().catch(() => {
  // guard() already redirected on a missing session.
});
