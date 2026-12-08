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
4. Run `user_rooms.sql` — adds the room ↔ user assignment table used to scope
   what a viewer can see.
5. Run `views.sql` — creates the four reporting views (safe to re-run).
6. Run `seed.sql` — inserts the reference tables and demo data (safe to re-run).
   Skip it on production data; it is only there so the views are not empty.
7. Start the server:
   ```bash
   npm start
   ```
8. Open http://localhost:3000, sign in, and you land on `/dashboard`.

## Frontend

| File | Purpose |
| --- | --- |
| `public/index.html` + `assets/auth.js` | Sign in / register. A visitor who already has a session is redirected to `/dashboard`. |
| `public/dashboard.html` + `assets/dashboard.js` | Viewer dashboard: rooms, devices, current conditions, daily statistics, device health and occupancy. |
| `public/admin.html` + `assets/admin.js` | Admin panel: room and device CRUD plus viewer → room assignments. |
| `public/assets/api.js` | `fetch` wrapper, session guard and value formatters (dates, durations, numbers). |
| `public/assets/ui.js` | Table rendering and status badges shared by both pages. |
| `public/assets/styles.css` | Shared styles; colours follow the OS light/dark preference. |

`GET /dashboard` and `GET /admin` serve the two pages. Everything shown there
comes from the API below, so the room scope is enforced by the server: a viewer
only sees rooms assigned in `user_rooms`, while an admin sees everything. The
dashboard has a room filter (applies to every tab) and the statistics tab has
sensor type and date range filters.

## Administration

Admins open `/admin` (the dashboard shows an "Admin panel" link for them). It
has three tabs:

- **Rooms** — add, edit and delete rooms. A room that still has devices or
  occupancy history cannot be deleted (`409`).
- **Devices** — add, edit and delete devices with their room, status
  (`ACTIVE`, `INACTIVE`, `MAINTENANCE`, `ERROR`) and an optional MAC address.
  MACs are uppercased and must be unique. A device with sensors, measurements
  or alerts cannot be deleted (`409`).
- **Users & access** — pick a viewer and tick the rooms they may see. Saving
  replaces the whole set; unticking everything removes access. Admins ignore
  `user_rooms` and always see all rooms.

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
- `user_rooms` — `user_id` → `users`, `room_id` → `rooms`; a viewer only sees
  rooms listed here, an admin sees everything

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

## Views

`views.sql` creates four read-only views. All of them require the data to go
through `measurement_batches.measured_at` — `measurements` has no timestamp of
its own.

| View | Columns |
| --- | --- |
| `v_current_room_conditions` | `room_id, room_name, sensor_type_id, sensor_type_code, sensor_type_name, unit, sensor_id, device_id, value, measured_at, measurement_age` — latest reading per sensor type per room |
| `v_daily_measurement_statistics` | `room_id, room_name, sensor_type_id, sensor_type_code, sensor_type_name, unit, day, sample_count, avg_value, min_value, max_value` — grouped by day in `Europe/Warsaw` |
| `v_device_health` | `device_id, device_name, mac_address, room_id, room_name, status_id, status_code, status_name, installed_at, last_seen_at, time_since_seen, is_online, sensor_count, active_sensor_count` — `is_online` means contact within 10 minutes |
| `v_room_occupancy` | `room_id, room_name, session_id, started_at, occupied_for, is_occupied` — current open occupancy session |

The views use `security_invoker = true`, so they respect the caller's
permissions instead of the view owner's.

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

Read routes work for both roles. An admin sees every room, a viewer only the
rooms assigned in `user_rooms`; a `roomId` outside that scope answers `404`
rather than leaking that the room exists. Write routes are admin-only (`403`
for a viewer).

| Route | Access | Description |
| --- | --- | --- |
| `POST /api/register` | public | Create an account (5 attempts / hour), signs in immediately |
| `POST /api/login` | public | Sign in, sets the `session` cookie (10 attempts / 15 min) |
| `POST /api/logout` | public | Clears the session cookie |
| `GET /api/me` | signed in | Email, full name and role of the current user |
| `GET /api/rooms` | signed in | Rooms with `deviceCount`; optional `?roomId=` |
| `GET /api/devices` | signed in | Devices with room and status; optional `?roomId=` |
| `GET /api/views/current-conditions` | signed in | `v_current_room_conditions` rows |
| `GET /api/views/daily-statistics` | signed in | `v_daily_measurement_statistics`; `?roomId&sensorTypeId&from&to` (`YYYY-MM-DD`, default last 30 days) |
| `GET /api/views/device-health` | signed in | `v_device_health` rows |
| `GET /api/views/room-occupancy` | signed in | `v_room_occupancy` rows |
| `POST /api/rooms` | admin | Create a room `{ name, description?, area_m2? }` |
| `PATCH /api/rooms/:id` | admin | Update room fields |
| `DELETE /api/rooms/:id` | admin | Delete a room; `409` if it has devices or occupancy history |
| `POST /api/devices` | admin | Create a device `{ name, room_id, status_code?, mac_address? }` |
| `PATCH /api/devices/:id` | admin | Update name, room, status or MAC |
| `DELETE /api/devices/:id` | admin | Delete a device; `409` if it has sensors, measurements or alerts |
| `GET /api/users` | admin | Accounts with their role |
| `GET /api/users/:id/rooms` | admin | Rooms assigned to a user |
| `PUT /api/users/:id/rooms` | admin | Replace assignments `{ roomIds: [1, 2] }` |
| `GET /api/lookups` | admin | Device statuses, sensor types and roles for the admin forms |

The reporting endpoints read the SQL views, so run `views.sql` before using
them. A viewer with no assigned rooms gets `[]`; unknown or out-of-scope ids
return `400`/`404` rather than an empty list.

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
