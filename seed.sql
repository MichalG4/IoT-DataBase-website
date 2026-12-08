-- Dane startowe: tabele słownikowe + dane demo, żeby widoki zwracały wiersze.
-- Uruchom po schema.sql, user_rooms.sql i views.sql. Skrypt jest idempotentny.
--
-- Nie tworzy kont użytkowników (to robi rejestracja / panel admina). Jeśli
-- istnieje choć jeden użytkownik z rolą "viewer", dostanie przypisane pokoje demo.

-- 1. Tabele słownikowe -------------------------------------------------------

insert into public.user_roles (code, name) values
    ('admin',  'Administrator'),
    ('viewer', 'Viewer')
on conflict (code) do nothing;

insert into public.device_statuses (code, name) values
    ('ACTIVE',      'Aktywne'),
    ('INACTIVE',    'Nieaktywne'),
    ('MAINTENANCE', 'Konserwacja'),
    ('ERROR',       'Błąd')
on conflict (code) do nothing;

insert into public.sensor_types (code, name, unit, description) values
    ('TEMPERATURE', 'Temperatura',          '°C',  'Temperatura powietrza'),
    ('HUMIDITY',    'Wilgotność',           '%',   'Wilgotność względna powietrza'),
    ('PRESSURE',    'Ciśnienie',            'hPa', 'Ciśnienie atmosferyczne'),
    ('LIGHT',       'Natężenie światła',    'lux', 'Natężenie oświetlenia'),
    ('RADAR',       'Radar',                null,  'Radar do wykrywania obecności człowieka')
on conflict (code) do nothing;

insert into public.measurement_sources (code, name) values
    ('AUTOMATIC', 'Automatyczny pomiar z ESP32'),
    ('MANUAL',    'Pomiar ręczny'),
    ('IMPORTED',  'Dane zaimportowane')
on conflict (code) do nothing;

insert into public.alert_priorities (code, name, priority_level) values
    ('LOW',      'Niski',      1),
    ('MEDIUM',   'Średni',     2),
    ('HIGH',     'Wysoki',     3),
    ('CRITICAL', 'Krytyczny',  4)
on conflict (code) do nothing;

insert into public.alert_statuses (code, name) values
    ('OPEN',        'Otwarty'),
    ('ACKNOWLEDGED','Potwierdzony'),
    ('RESOLVED',    'Rozwiązany')
on conflict (code) do nothing;

insert into public.alert_types (code, name, description) values
    ('THRESHOLD', 'Przekroczenie progu', 'Pomiar poza dozwolonym zakresem'),
    ('OFFLINE',   'Brak kontaktu',       'Urządzenie nie raportuje')
on conflict (code) do nothing;

-- 2. Dane demo ---------------------------------------------------------------

do $$
declare
    v_room_1   bigint;
    v_room_2   bigint;
    v_device   bigint;
    v_status   bigint;
    v_source   bigint;
    v_batch    bigint;
    v_ts       timestamptz;
    v_day      int;
    v_hour     int;
begin
    select id into v_status from public.device_statuses where code = 'ACTIVE';
    select id into v_source from public.measurement_sources where code = 'AUTOMATIC';

    -- Pokoje (rooms.name nie jest unikalne, więc szukamy po nazwie ręcznie)
    select id into v_room_1 from public.rooms where name = 'Sala konferencyjna' order by id limit 1;
    if v_room_1 is null then
        insert into public.rooms (name, description, area_m2)
        values ('Sala konferencyjna', 'Pokój demo z czujnikami', 34.5)
        returning id into v_room_1;
    end if;

    select id into v_room_2 from public.rooms where name = 'Biuro 101' order by id limit 1;
    if v_room_2 is null then
        insert into public.rooms (name, description, area_m2)
        values ('Biuro 101', 'Pokój demo bez urządzeń', 18.0)
        returning id into v_room_2;
    end if;

    -- Urządzenie demo
    select id into v_device from public.devices where name = 'ESP32 Demo' order by id limit 1;
    if v_device is null then
        insert into public.devices (room_id, status_id, name, mac_address, last_seen_at)
        values (v_room_1, v_status, 'ESP32 Demo', 'AA:BB:CC:DD:EE:FF', now())
        returning id into v_device;
    end if;

    -- Sensory (jeden na typ)
    insert into public.sensors (device_id, sensor_type_id, name)
    select v_device, st.id, st.name
      from public.sensor_types st
     where st.code in ('TEMPERATURE', 'HUMIDITY', 'PRESSURE', 'LIGHT', 'RADAR')
       and not exists (
           select 1 from public.sensors s
            where s.device_id = v_device and s.sensor_type_id = st.id
       );

    -- 7 dni pomiarów godzinowych (tylko jeśli urządzenie nie ma jeszcze żadnej partii)
    if not exists (select 1 from public.measurement_batches where device_id = v_device) then
        for v_day in 0..6 loop
            for v_hour in 0..23 loop
                v_ts := date_trunc('hour', now())
                        - make_interval(days => v_day, hours => v_hour);

                insert into public.measurement_batches
                       (device_id, source_id, external_batch_id, measured_at)
                values (v_device, v_source, gen_random_uuid(), v_ts)
                returning id into v_batch;

                insert into public.measurements (batch_id, sensor_id, value)
                select v_batch, s.id,
                       round((case st.code
                                  when 'TEMPERATURE' then 21 + 3  * sin(2 * pi() * (v_hour + v_day) / 24.0)
                                  when 'HUMIDITY'    then 50 + 10 * cos(2 * pi() * (v_hour + v_day) / 24.0)
                                  when 'PRESSURE'    then 1005 + 4 * sin(2 * pi() * (v_hour + v_day) / 48.0)
                                  else 50 + 300 * greatest(0, sin(pi() * (v_hour - 6) / 12.0))
                              end)::numeric, 4)
                  from public.sensors s
                  join public.sensor_types st on st.id = s.sensor_type_id
                 where s.device_id = v_device
                   and st.code in ('TEMPERATURE', 'HUMIDITY', 'PRESSURE', 'LIGHT');

                if v_hour % 3 = 0 then
                    insert into public.radar_detections
                           (sensor_id, detected, position_x, position_y, measured_at)
                    select s.id, true, 1.500, 2.500, v_ts
                      from public.sensors s
                      join public.sensor_types st on st.id = s.sensor_type_id
                     where s.device_id = v_device
                       and st.code = 'RADAR';
                end if;
            end loop;
        end loop;
    end if;

    -- Obecność: jedna otwarta sesja + dwie zamknięte (indeks uq_active_occupancy_room
    -- dopuszcza tylko jedną otwartą sesję na pokój)
    if not exists (select 1 from public.occupancy_sessions
                    where room_id = v_room_1 and ended_at is null) then
        insert into public.occupancy_sessions (room_id, started_at)
        values (v_room_1, now() - interval '25 minutes');
    end if;

    if not exists (select 1 from public.occupancy_sessions
                    where room_id = v_room_1 and ended_at is not null) then
        insert into public.occupancy_sessions (room_id, started_at, ended_at) values
            (v_room_1, now() - interval '1 day 3 hours', now() - interval '1 day 2 hours'),
            (v_room_1, now() - interval '2 days 5 hours', now() - interval '2 days 4 hours');
    end if;

    -- Przypisz pokoje demo do wszystkich viewerów
    insert into public.user_rooms (user_id, room_id)
    select u.id, r.id
      from public.users u
      join public.user_roles ur on ur.id = u.role_id
      cross join (values (v_room_1), (v_room_2)) as r(id)
     where ur.code = 'viewer'
    on conflict do nothing;
end $$;
