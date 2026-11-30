const {neon} = require('@neondatabase/serverless');

let sqlInstance = null;
let schemaReady = null;

function getSql() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not configured');
  if (!sqlInstance) sqlInstance = neon(process.env.DATABASE_URL);
  return sqlInstance;
}

// Mismo contenido que postgres-schema.sql, aplicado una vez por instancia.
// Así la app funciona aunque no se haya vuelto a ejecutar el SQL después de actualizar.
async function ensureSchema(sql) {
  if (!schemaReady) {
    schemaReady = (async () => {
      await sql`create table if not exists public.gym_state (
        id text primary key check (id = 'lubox'),
        data jsonb not null default '{"students":[],"payments":[],"settings":{"whatsappRemindersEnabled":false,"reminderDays":14}}'::jsonb,
        updated_at timestamptz not null default now())`;
      await sql`create table if not exists public.whatsapp_reminder_log (
        id bigint generated always as identity primary key,
        student_id text not null,
        due_date date not null,
        status text not null check (status in ('pending', 'sent', 'failed')),
        updated_at timestamptz not null default now(),
        sent_at timestamptz,
        provider_message_id text,
        error text,
        unique (student_id, due_date))`;
      await sql`alter table public.whatsapp_reminder_log
        add column if not exists student_name text,
        add column if not exists phone text,
        add column if not exists overdue_days integer,
        add column if not exists delivery_status text,
        add column if not exists delivery_error text,
        add column if not exists delivery_updated_at timestamptz`;
      await sql`create index if not exists whatsapp_reminder_log_message_idx on public.whatsapp_reminder_log (provider_message_id)`;
      await sql`create index if not exists whatsapp_reminder_log_updated_idx on public.whatsapp_reminder_log (updated_at desc)`;
    })().catch(error => { schemaReady = null; throw error; });
  }
  return schemaReady;
}

async function getReadySql() {
  const sql = getSql();
  await ensureSchema(sql);
  return sql;
}

module.exports = {getSql, getReadySql, ensureSchema};
