-- Pokój <-> użytkownik. Viewer widzi tylko pokoje wymienione w tej tabeli,
-- admin widzi wszystko (filtrowanie po stronie API).
--
-- Uruchom w Supabase -> SQL Editor, po schema.sql, przed seed.sql.
-- Wymaga istniejących tabel public.users i public.rooms.

create table if not exists public.user_rooms (
    user_id     bigint not null references public.users(id) on delete cascade,
    room_id     bigint not null references public.rooms(id) on delete cascade,
    assigned_at timestamp with time zone not null default now(),
    primary key (user_id, room_id)
);

create index if not exists idx_user_rooms_room on public.user_rooms (room_id);

comment on table public.user_rooms is
    'Pokoje widoczne dla danego użytkownika (rola viewer).';

-- schema.sql ma ALTER DEFAULT PRIVILEGES, które daje anon/authenticated dostęp do
-- nowych tabel. Serwer używa klucza sekretnego, więc odbieramy go tutaj.
revoke all on table public.user_rooms from anon, authenticated;
grant all on table public.user_rooms to service_role;
