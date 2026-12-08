# Sensor login

Small Express app that serves a login page and authenticates users stored in
Supabase. Sessions are kept in an httpOnly JWT cookie.

## Requirements

- Node.js 18+ (Node 20+ recommended — `@supabase/supabase-js` prints a
  deprecation warning on Node 18)
- A Supabase project

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill it in:
   ```bash
   cp .env.example .env
   ```
3. Create the database schema: open the Supabase dashboard → SQL Editor,
   paste the contents of `schema.sql` and run it **once, on an empty project**.
   Re-running it fails, because the `ADD CONSTRAINT` and `CREATE INDEX`
   statements are not idempotent.
4. Seed the reference tables — `schema.sql` creates structure only, it
   contains no `INSERT`s. At minimum `user_roles` is required before you can
   add a user (see [Database](#database)).
5. Start the server:
   ```bash
   npm start
   ```
6. Open http://localhost:3000

## Environment variables

| Variable | Description |
| --- | --- |
| `SUPABASE_URL` | Project URL, from Supabase → Project Settings → API |
| `SUPABASE_SECRET_KEY` | Secret key (`sb_secret_...`) or legacy `service_role` key. Server-side only — it bypasses RLS, so never ship it to the browser. |
| `JWT_SECRET` | Any long random string. Generate with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `PORT` | HTTP port, defaults to `3000` |
| `DEFAULT_ROLE_CODE` | Role given to new accounts, defaults to `viewer`. Server-side only — clients cannot pick their role. |

The server refuses to start if any of the first three are missing, or if
`JWT_SECRET` is still `change-me`.

## Database

The full schema lives in [`schema.sql`](schema.sql). The app itself only uses
these tables:

- `user_roles` — `id`, `code` (e.g. `admin`, `viewer`), `name`
- `users` — `id` (bigint), `role_id` → `user_roles` (NOT NULL), `email`
  (stored lowercase, unique), `password_hash` (bcrypt), `full_name`,
  `is_active`
- `rooms` — `id`, `name`
- `devices` — `id`, `name`, `last_seen_at`, `room_id` → `rooms` (NOT NULL),
  `status_id` → `device_statuses` (NOT NULL)

`schema.sql` creates structure only — it has no `INSERT`s. Insert the
reference rows first, then create an account from a bcrypt hash:

```bash
node -e "console.log(require('bcryptjs').hashSync('test1234', 12))"
```

```sql
insert into user_roles (code, name) values ('admin', 'Administrator')
on conflict (code) do nothing;

insert into users (email, full_name, password_hash, role_id)
values ('admin@example.com', 'Admin', '<HASH>',
        (select id from user_roles where code = 'admin'));
```

## Supabase CLI (optional)

`supabase` is a dev dependency, so `npm install` also pulls the CLI. It is only
needed for linking the project and for regenerating `schema.sql` from it:

```bash
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase db dump --schema public -f schema.sql
```

Linking writes machine-specific state to `supabase/.temp/`, which is ignored by
git.

## API

| Route | Access | Description |
| --- | --- | --- |
| `POST /api/register` | public | Create an account (5 attempts / hour), signs in immediately |
| `POST /api/login` | public | Sign in, sets the `session` cookie (10 attempts / 15 min) |
| `POST /api/logout` | public | Clears the session cookie |
| `GET /api/me` | signed in | Email, full name and role of the current user |
| `GET /api/devices` | admin | Devices with their room names |

## Registration

`POST /api/register` accepts `{ email, password, fullName }` and creates an
active account with the role from `DEFAULT_ROLE_CODE` (`viewer` by default):

- e-mail is trimmed and lowercased, so it matches the login lookup
- password must be 8–72 characters (bcrypt ignores anything past 72 bytes)
- duplicate e-mail → `409`
- the client cannot choose a role; a missing `DEFAULT_ROLE_CODE` row returns
  `503`, so seed `user_roles` first

The response sets the session cookie, so a new user is signed in right away.

## Notes

- Emails must be stored in lowercase; login does an exact match.
- Locally keep `NODE_ENV` unset. Setting it to `production` marks the cookie
  `secure`, so it will not be stored over plain `http://localhost`.
- Restart the server after editing `.env` — it is read only on startup.
- **Security:** `schema.sql` grants `anon` full access to every table and does
  not enable row level security, so the public anon/publishable key could read
  `users.password_hash`. The server uses the secret key and never ships the
  anon key, but before deploying enable RLS (at least on `users`) and revoke
  `anon` access.
