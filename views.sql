-- Cztery widoki raportowe. Uruchom w Supabase -> SQL Editor po schema.sql.
-- Są idempotentne (create or replace), więc można je uruchamiać wielokrotnie.
--
-- Kolumny każdego widoku są opisane w README (sekcja "Views").

-- Ostatni dostępny pomiar każdego typu sensora w danym pomieszczeniu.
create or replace view public.v_current_room_conditions
with (security_invoker = true) as
with latest as (
    select distinct on (d.room_id, s.sensor_type_id)
           d.room_id,
           d.id as device_id,
           s.id as sensor_id,
           s.sensor_type_id,
           m.value,
           b.measured_at
      from public.measurements m
      join public.measurement_batches b on b.id = m.batch_id
      join public.sensors s           on s.id = m.sensor_id
      join public.devices d           on d.id = s.device_id
     order by d.room_id, s.sensor_type_id, b.measured_at desc, m.id desc
)
select l.room_id,
       r.name  as room_name,
       l.sensor_type_id,
       st.code as sensor_type_code,
       st.name as sensor_type_name,
       st.unit,
       l.sensor_id,
       l.device_id,
       l.value,
       l.measured_at,
       now() - l.measured_at as measurement_age
  from latest l
  join public.rooms r        on r.id = l.room_id
  join public.sensor_types st on st.id = l.sensor_type_id;

-- Dzienne średnie, minima i maksima dla poszczególnych typów sensorów.
create or replace view public.v_daily_measurement_statistics
with (security_invoker = true) as
select d.room_id,
       r.name  as room_name,
       s.sensor_type_id,
       st.code as sensor_type_code,
       st.name as sensor_type_name,
       st.unit,
       (b.measured_at at time zone 'Europe/Warsaw')::date as day,
       count(*)                     as sample_count,
       round(avg(m.value), 2)       as avg_value,
       min(m.value)                 as min_value,
       max(m.value)                 as max_value
  from public.measurements m
  join public.measurement_batches b on b.id = m.batch_id
  join public.sensors s             on s.id = m.sensor_id
  join public.sensor_types st       on st.id = s.sensor_type_id
  join public.devices d             on d.id = s.device_id
  join public.rooms r               on r.id = d.room_id
 group by d.room_id, r.name, s.sensor_type_id, st.code, st.name, st.unit,
          (b.measured_at at time zone 'Europe/Warsaw')::date;

-- Informacja o urządzeniu, jego statusie i czasie ostatniego kontaktu.
create or replace view public.v_device_health
with (security_invoker = true) as
select dv.id   as device_id,
       dv.name as device_name,
       dv.mac_address,
       dv.room_id,
       r.name  as room_name,
       dv.status_id,
       ds.code as status_code,
       ds.name as status_name,
       dv.installed_at,
       dv.last_seen_at,
       now() - dv.last_seen_at as time_since_seen,
       coalesce(dv.last_seen_at > now() - interval '10 minutes', false) as is_online,
       (select count(*) from public.sensors s
         where s.device_id = dv.id) as sensor_count,
       (select count(*) from public.sensors s
         where s.device_id = dv.id and s.is_active) as active_sensor_count
  from public.devices dv
  join public.rooms r            on r.id = dv.room_id
  join public.device_statuses ds on ds.id = dv.status_id;

-- Aktualna otwarta sesja obecności w pomieszczeniu (jedna na pokój).
create or replace view public.v_room_occupancy
with (security_invoker = true) as
select r.id   as room_id,
       r.name as room_name,
       o.id   as session_id,
       o.started_at,
       now() - o.started_at as occupied_for,
       (o.id is not null)   as is_occupied
  from public.rooms r
  left join public.occupancy_sessions o
         on o.room_id = r.id
        and o.ended_at is null;

-- schema.sql ma ALTER DEFAULT PRIVILEGES, które daje anon/authenticated dostęp do
-- nowych obiektów. Serwer używa klucza sekretnego, więc odbieramy go tutaj.
revoke all on public.v_current_room_conditions      from anon, authenticated;
revoke all on public.v_daily_measurement_statistics from anon, authenticated;
revoke all on public.v_device_health                from anon, authenticated;
revoke all on public.v_room_occupancy               from anon, authenticated;
