import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createClient } from '@supabase/supabase-js';
import path from 'path';
import { fileURLToPath } from 'url';
import ws from 'ws';

const { SUPABASE_URL, SUPABASE_SECRET_KEY, JWT_SECRET, PORT = 3000, DEFAULT_ROLE_CODE = 'viewer' } = process.env;
if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !JWT_SECRET || JWT_SECRET === 'change-me') {
  console.error('Set SUPABASE_URL, SUPABASE_SECRET_KEY and a real JWT_SECRET in .env');
  process.exit(1);
}

// The secret key bypasses RLS, so this client must only ever live on the server.
const supabase = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { transport: ws },
});

const app = express();
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());
app.use(express.static(PUBLIC_DIR));

const COOKIE = 'session';
const cookieOptions = {
  httpOnly: true,
  sameSite: 'strict',
  secure: process.env.NODE_ENV === 'production',
  maxAge: 8 * 60 * 60 * 1000,
};

function issueSession(res, userId) {
  const token = jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: '8h' });
  res.cookie(COOKIE, token, cookieOptions);
}

// Compared against when the email doesn't exist, so timing doesn't reveal valid emails
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Too many attempts. Try again in 15 minutes.' },
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: { error: 'Too many accounts created. Try again later.' },
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

app.post('/api/login', loginLimiter, async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  if (!email || !password) {
    return res.status(400).json({ error: 'Enter your email and password.' });
  }

  // Emails must be stored in lowercase for this exact match to work
  const { data: user, error } = await supabase
    .from('users')
    .select('id, password_hash, is_active')
    .eq('email', email)
    .maybeSingle();

  if (error) {
    console.error(error);
    return res.status(500).json({ error: 'Server error. Try again later.' });
  }

  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok || !user.is_active) {
    return res.status(401).json({ error: 'Wrong email or password.' });
  }

  issueSession(res, user.id);
  res.json({ ok: true });
});

app.post('/api/register', registerLimiter, async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const fullName = String(req.body?.fullName ?? '').trim().slice(0, 100) || null;

  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: 'Password must be at most 72 bytes.' });
  }

  // The role is chosen by the server, never by the client, so nobody can sign up as admin
  const { data: role, error: roleError } = await supabase
    .from('user_roles')
    .select('id')
    .eq('code', DEFAULT_ROLE_CODE)
    .maybeSingle();

  if (roleError) {
    console.error(roleError);
    return res.status(500).json({ error: 'Server error. Try again later.' });
  }
  if (!role) {
    return res
      .status(503)
      .json({ error: 'Registration is not configured. Contact an administrator.' });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const { data: created, error: insertError } = await supabase
    .from('users')
    .insert({ email, full_name: fullName, password_hash: passwordHash, role_id: role.id })
    .select('id')
    .single();

  if (insertError) {
    // Unique violation on users.email — the email is already taken
    if (insertError.code === '23505') {
      return res.status(409).json({ error: 'This email is already registered.' });
    }
    console.error(insertError);
    return res.status(500).json({ error: 'Server error. Try again later.' });
  }

  issueSession(res, created.id);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  res.clearCookie(COOKIE, { ...cookieOptions, maxAge: undefined });
  res.json({ ok: true });
});

// Verifies the cookie, then loads the user fresh so disabling an account
// or changing a role takes effect immediately.
export async function requireAuth(req, res, next) {
  try {
    const { sub } = jwt.verify(req.cookies[COOKIE] ?? '', JWT_SECRET);
    const { data, error } = await supabase
      .from('users')
      .select('id, email, full_name, user_roles(code)')
      .eq('id', sub)
      .eq('is_active', true)
      .maybeSingle();
    if (error || !data) throw new Error('no user');
    req.user = { ...data, role: data.user_roles.code };
    next();
  } catch {
    res.status(401).json({ error: 'Not signed in.' });
  }
}

export const requireAdmin = (req, res, next) =>
  req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only.' });

app.get('/api/me', requireAuth, (req, res) => {
  const { email, full_name, role } = req.user;
  res.json({ email, fullName: full_name, role });
});

// Clean URLs for the HTML pages (the .html files are also served as-is).
app.get('/dashboard', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'dashboard.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

// Small async wrapper so thrown Supabase errors reach the error handler below.
const route = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

const bodyOf = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const isDate = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value));

const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;

const ROOM_SELECT = 'id, name, description, area_m2, created_at';
const DEVICE_SELECT =
  'id, name, mac_address, room_id, installed_at, last_seen_at, rooms(name), device_statuses(code, name)';

const roomRow = (row) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  areaM2: row.area_m2,
  createdAt: row.created_at,
});

const deviceRow = (row) => ({
  id: row.id,
  name: row.name,
  macAddress: row.mac_address,
  roomId: row.room_id,
  roomName: row.rooms?.name ?? null,
  statusCode: row.device_statuses?.code ?? null,
  statusName: row.device_statuses?.name ?? null,
  installedAt: row.installed_at,
  lastSeenAt: row.last_seen_at,
});

// Admin sees everything, a viewer only rooms assigned in user_rooms.
async function visibleRoomIds(user) {
  if (user.role === 'admin') return null;
  const { data, error } = await supabase
    .from('user_rooms')
    .select('room_id')
    .eq('user_id', user.id);
  if (error) throw error;
  return data.map((row) => row.room_id);
}

// Loads the room scope once per request and validates an optional ?roomId=.
const roomFilter = route(async (req, res, next) => {
  req.roomIds = await visibleRoomIds(req.user);

  if (req.query.roomId === undefined) {
    req.roomId = null;
    return next();
  }
  const roomId = parseId(req.query.roomId);
  if (roomId === null) {
    return res.status(400).json({ error: 'Invalid roomId.' });
  }
  if (req.roomIds !== null && !req.roomIds.includes(roomId)) {
    return res.status(404).json({ error: 'Room not found.' });
  }
  req.roomId = roomId;
  next();
});

async function roomExists(id) {
  const { data, error } = await supabase.from('rooms').select('id').eq('id', id).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

async function resolveStatusId(code) {
  const { data, error } = await supabase
    .from('device_statuses')
    .select('id')
    .eq('code', code)
    .maybeSingle();
  if (error) throw error;
  return data?.id ?? null;
}

function readRoomFields(body, { partial }) {
  const out = {};

  if (!partial || 'name' in body) {
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 100) return { error: 'Name is required (max 100 characters).' };
    out.name = name;
  }
  if (!partial || 'description' in body) {
    const description = String(body.description ?? '').trim();
    if (description.length > 1000) {
      return { error: 'Description is too long (max 1000 characters).' };
    }
    out.description = description || null;
  }
  if (!partial || 'area_m2' in body) {
    const raw = body.area_m2;
    if (raw === undefined || raw === null || raw === '') {
      out.area_m2 = null;
    } else {
      const area = Number(raw);
      if (!Number.isFinite(area) || area <= 0 || area > 999999.99) {
        return { error: 'area_m2 must be a positive number.' };
      }
      out.area_m2 = Math.round(area * 100) / 100;
    }
  }
  return out;
}

function readDeviceFields(body, { partial }) {
  const out = {};

  if (!partial || 'name' in body) {
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 100) return { error: 'Name is required (max 100 characters).' };
    out.name = name;
  }
  if (!partial || 'room_id' in body) {
    const roomId = parseId(body.room_id);
    if (!roomId) return { error: 'room_id is required.' };
    out.room_id = roomId;
  }
  if (!partial || 'status_code' in body) {
    out.status_code = String(body.status_code ?? '').trim().toUpperCase() || 'ACTIVE';
  }
  if (!partial || 'mac_address' in body) {
    const raw = String(body.mac_address ?? '').trim();
    if (!raw) {
      out.mac_address = null;
    } else {
      const mac = raw.toUpperCase();
      if (!MAC_RE.test(mac)) return { error: 'mac_address must look like AA:BB:CC:DD:EE:FF.' };
      out.mac_address = mac;
    }
  }
  return out;
}

// Runs a reporting view with the caller's room scope already applied.
async function selectView(view, req, order = []) {
  if (req.roomIds && req.roomIds.length === 0) return [];

  let query = supabase.from(view).select('*');
  for (const [column, options] of order) query = query.order(column, options);

  if (req.roomId !== null) {
    query = query.eq('room_id', req.roomId);
  } else if (req.roomIds) {
    query = query.in('room_id', req.roomIds);
  }

  const { data, error } = await query;
  if (error) throw error;
  return data;
}

const defaultFrom = () =>
  new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Read routes (admin sees everything, viewer only assigned rooms)
// ---------------------------------------------------------------------------

app.get('/api/rooms', requireAuth, roomFilter, route(async (req, res) => {
  if (req.roomIds && req.roomIds.length === 0) return res.json([]);

  let query = supabase
    .from('rooms')
    .select(`${ROOM_SELECT}, devices(id)`)
    .order('name');

  if (req.roomId !== null) query = query.eq('id', req.roomId);
  else if (req.roomIds) query = query.in('id', req.roomIds);

  const { data, error } = await query;
  if (error) throw error;
  res.json(data.map((row) => ({ ...roomRow(row), deviceCount: row.devices.length })));
}));

app.get('/api/devices', requireAuth, roomFilter, route(async (req, res) => {
  if (req.roomIds && req.roomIds.length === 0) return res.json([]);

  let query = supabase.from('devices').select(DEVICE_SELECT).order('name');
  if (req.roomId !== null) query = query.eq('room_id', req.roomId);
  else if (req.roomIds) query = query.in('room_id', req.roomIds);

  const { data, error } = await query;
  if (error) throw error;
  res.json(data.map(deviceRow));
}));

app.get('/api/views/current-conditions', requireAuth, roomFilter, route(async (req, res) => {
  res.json(await selectView('v_current_room_conditions', req, [
    ['room_name'],
    ['sensor_type_name'],
  ]));
}));

app.get('/api/views/daily-statistics', requireAuth, roomFilter, route(async (req, res) => {
  const { from, to, sensorTypeId } = req.query;

  if (from !== undefined && !isDate(from)) {
    return res.status(400).json({ error: 'from must be a date in YYYY-MM-DD format.' });
  }
  if (to !== undefined && !isDate(to)) {
    return res.status(400).json({ error: 'to must be a date in YYYY-MM-DD format.' });
  }
  const sensorId = sensorTypeId === undefined ? null : parseId(sensorTypeId);
  if (sensorTypeId !== undefined && sensorId === null) {
    return res.status(400).json({ error: 'Invalid sensorTypeId.' });
  }

  if (req.roomIds && req.roomIds.length === 0) return res.json([]);

  let query = supabase
    .from('v_daily_measurement_statistics')
    .select('*')
    .order('day', { ascending: false })
    .order('sensor_type_name');

  if (req.roomId !== null) query = query.eq('room_id', req.roomId);
  else if (req.roomIds) query = query.in('room_id', req.roomIds);
  if (sensorId) query = query.eq('sensor_type_id', sensorId);
  query = query.gte('day', from ?? defaultFrom());
  if (to) query = query.lte('day', to);

  const { data, error } = await query.limit(2000);
  if (error) throw error;
  res.json(data);
}));

app.get('/api/views/device-health', requireAuth, roomFilter, route(async (req, res) => {
  res.json(await selectView('v_device_health', req, [['device_name']]));
}));

app.get('/api/views/room-occupancy', requireAuth, roomFilter, route(async (req, res) => {
  res.json(await selectView('v_room_occupancy', req, [['room_name']]));
}));

// ---------------------------------------------------------------------------
// Admin: rooms
// ---------------------------------------------------------------------------

app.post('/api/rooms', requireAuth, requireAdmin, route(async (req, res) => {
  const fields = readRoomFields(bodyOf(req), { partial: false });
  if (fields.error) return res.status(400).json({ error: fields.error });

  const { data, error } = await supabase.from('rooms').insert(fields).select(ROOM_SELECT).single();
  if (error) throw error;
  res.status(201).json(roomRow(data));
}));

app.patch('/api/rooms/:id', requireAuth, requireAdmin, route(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid room id.' });

  const fields = readRoomFields(bodyOf(req), { partial: true });
  if (fields.error) return res.status(400).json({ error: fields.error });
  if (Object.keys(fields).length === 0) {
    return res.status(400).json({ error: 'Nothing to update.' });
  }

  const { data, error } = await supabase
    .from('rooms')
    .update(fields)
    .eq('id', id)
    .select(ROOM_SELECT)
    .maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ error: 'Room not found.' });
  res.json(roomRow(data));
}));

app.delete('/api/rooms/:id', requireAuth, requireAdmin, route(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid room id.' });

  const { data, error } = await supabase.from('rooms').delete().eq('id', id).select('id');
  if (error) {
    if (error.code === '23503') {
      return res
        .status(409)
        .json({ error: 'Room has devices or occupancy history. Remove them first.' });
    }
    throw error;
  }
  if (data.length === 0) return res.status(404).json({ error: 'Room not found.' });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Admin: devices
// ---------------------------------------------------------------------------

app.post('/api/devices', requireAuth, requireAdmin, route(async (req, res) => {
  const fields = readDeviceFields(bodyOf(req), { partial: false });
  if (fields.error) return res.status(400).json({ error: fields.error });

  if (!(await roomExists(fields.room_id))) {
    return res.status(400).json({ error: 'Room does not exist.' });
  }
  const statusId = await resolveStatusId(fields.status_code);
  if (!statusId) return res.status(400).json({ error: 'Unknown status_code.' });

  const { data, error } = await supabase
    .from('devices')
    .insert({
      name: fields.name,
      room_id: fields.room_id,
      status_id: statusId,
      mac_address: fields.mac_address,
      created_by: req.user.id,
    })
    .select(DEVICE_SELECT)
    .single();

  if (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'This MAC address is already in use.' });
    }
    throw error;
  }
  res.status(201).json(deviceRow(data));
}));

app.patch('/api/devices/:id', requireAuth, requireAdmin, route(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid device id.' });

  const fields = readDeviceFields(bodyOf(req), { partial: true });
  if (fields.error) return res.status(400).json({ error: fields.error });

  const patch = {};
  if ('name' in fields) patch.name = fields.name;
  if ('mac_address' in fields) patch.mac_address = fields.mac_address;
  if ('room_id' in fields) {
    if (!(await roomExists(fields.room_id))) {
      return res.status(400).json({ error: 'Room does not exist.' });
    }
    patch.room_id = fields.room_id;
  }
  if ('status_code' in fields) {
    const statusId = await resolveStatusId(fields.status_code);
    if (!statusId) return res.status(400).json({ error: 'Unknown status_code.' });
    patch.status_id = statusId;
  }
  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: 'Nothing to update.' });
  }

  const { data, error } = await supabase
    .from('devices')
    .update(patch)
    .eq('id', id)
    .select(DEVICE_SELECT)
    .maybeSingle();
  if (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'This MAC address is already in use.' });
    }
    throw error;
  }
  if (!data) return res.status(404).json({ error: 'Device not found.' });
  res.json(deviceRow(data));
}));

app.delete('/api/devices/:id', requireAuth, requireAdmin, route(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid device id.' });

  const { data, error } = await supabase.from('devices').delete().eq('id', id).select('id');
  if (error) {
    if (error.code === '23503') {
      return res
        .status(409)
        .json({ error: 'Device has sensors, measurements or alerts. Remove them first.' });
    }
    throw error;
  }
  if (data.length === 0) return res.status(404).json({ error: 'Device not found.' });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Admin: users and room assignments
// ---------------------------------------------------------------------------

app.get('/api/users', requireAuth, requireAdmin, route(async (req, res) => {
  const { data, error } = await supabase
    .from('users')
    .select('id, email, full_name, is_active, created_at, user_roles(code, name)')
    .order('email');
  if (error) throw error;
  res.json(
    data.map((row) => ({
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      isActive: row.is_active,
      createdAt: row.created_at,
      role: row.user_roles?.code ?? null,
      roleName: row.user_roles?.name ?? null,
    })),
  );
}));

app.get('/api/users/:id/rooms', requireAuth, requireAdmin, route(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid user id.' });

  const { data: user, error: userError } = await supabase
    .from('users')
    .select('id')
    .eq('id', id)
    .maybeSingle();
  if (userError) throw userError;
  if (!user) return res.status(404).json({ error: 'User not found.' });

  const { data, error } = await supabase
    .from('user_rooms')
    .select('room_id, rooms(name)')
    .eq('user_id', id)
    .order('room_id');
  if (error) throw error;
  res.json(data.map((row) => ({ roomId: row.room_id, roomName: row.rooms?.name ?? null })));
}));

app.put('/api/users/:id/rooms', requireAuth, requireAdmin, route(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid user id.' });

  const body = bodyOf(req);
  if (!Array.isArray(body.roomIds)) {
    return res.status(400).json({ error: 'roomIds must be an array.' });
  }
  const roomIds = [...new Set(body.roomIds.map(parseId))];
  if (roomIds.some((value) => value === null)) {
    return res.status(400).json({ error: 'roomIds must contain positive integers.' });
  }

  const { data: user, error: userError } = await supabase
    .from('users')
    .select('id')
    .eq('id', id)
    .maybeSingle();
  if (userError) throw userError;
  if (!user) return res.status(404).json({ error: 'User not found.' });

  if (roomIds.length > 0) {
    const { data: rooms, error: roomsError } = await supabase
      .from('rooms')
      .select('id')
      .in('id', roomIds);
    if (roomsError) throw roomsError;
    if (rooms.length !== roomIds.length) {
      return res.status(400).json({ error: 'One or more rooms do not exist.' });
    }

    // Add first, delete afterwards: a failure cannot wipe the old assignments.
    const { error: upsertError } = await supabase
      .from('user_rooms')
      .upsert(
        roomIds.map((roomId) => ({ user_id: id, room_id: roomId })),
        { onConflict: 'user_id,room_id', ignoreDuplicates: true },
      );
    if (upsertError) throw upsertError;
  }

  let removal = supabase.from('user_rooms').delete().eq('user_id', id);
  if (roomIds.length > 0) {
    removal = removal.not('room_id', 'in', `(${roomIds.join(',')})`);
  }
  const { error: removeError } = await removal;
  if (removeError) throw removeError;

  res.json({ ok: true, roomIds });
}));

app.get('/api/lookups', requireAuth, requireAdmin, route(async (req, res) => {
  const [statuses, sensorTypes, roles] = await Promise.all([
    supabase.from('device_statuses').select('id, code, name').order('name'),
    supabase.from('sensor_types').select('id, code, name, unit').order('name'),
    supabase.from('user_roles').select('id, code, name').order('code'),
  ]);
  for (const result of [statuses, sensorTypes, roles]) {
    if (result.error) throw result.error;
  }
  res.json({
    statuses: statuses.data,
    sensorTypes: sensorTypes.data,
    roles: roles.data,
  });
}));

// ---------------------------------------------------------------------------
// Errors and startup
// ---------------------------------------------------------------------------

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Server error. Try again later.' });
});

app.listen(PORT, () => console.log(`Running at http://localhost:${PORT}`));
