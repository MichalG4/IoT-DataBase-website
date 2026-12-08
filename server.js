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
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), 'public')));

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

// Example admin-only route
app.get('/api/devices', requireAuth, requireAdmin, async (req, res) => {
  const { data, error } = await supabase
    .from('devices')
    .select('id, name, last_seen_at, rooms(name)')
    .order('name');
  if (error) return res.status(500).json({ error: 'Could not load devices.' });
  res.json(data);
});

app.listen(PORT, () => console.log(`Running at http://localhost:${PORT}`));
