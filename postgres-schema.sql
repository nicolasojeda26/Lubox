-- Lubox Cross · esquema de Neon Postgres.
-- Se puede ejecutar varias veces: crea lo que falta y no borra datos.

create table if not exists public.gym_state (
  id text primary key check (id = 'lubox'),
  data jsonb not null default '{"students":[],"payments":[],"settings":{"whatsappRemindersEnabled":false,"reminderDays":14}}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.whatsapp_reminder_log (
  id bigint generated always as identity primary key,
  student_id text not null,
  due_date date not null,
  status text not null check (status in ('pending', 'sent', 'failed')),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  provider_message_id text,
  error text,
  unique (student_id, due_date)
);

-- 2026-11-30: datos para el panel de avisos y estados de entrega que informa el webhook de Meta.
alter table public.whatsapp_reminder_log add column if not exists student_name text;
alter table public.whatsapp_reminder_log add column if not exists phone text;
alter table public.whatsapp_reminder_log add column if not exists overdue_days integer;
alter table public.whatsapp_reminder_log add column if not exists delivery_status text;
alter table public.whatsapp_reminder_log add column if not exists delivery_error text;
alter table public.whatsapp_reminder_log add column if not exists delivery_updated_at timestamptz;

create index if not exists whatsapp_reminder_log_message_idx on public.whatsapp_reminder_log (provider_message_id);
create index if not exists whatsapp_reminder_log_updated_idx on public.whatsapp_reminder_log (updated_at desc);
