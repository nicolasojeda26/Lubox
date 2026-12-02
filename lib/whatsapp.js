const crypto = require('node:crypto');
const {normalizePhone} = require('./phone');

// La última versión publicada por Meta (nov. 2026) es v26.0. La configuración original pedía v27.0,
// que no existe: con ese valor Meta rechaza todos los envíos. Versiones posteriores a la última
// verificada se ignoran; subir MAX_GRAPH_MAJOR al comprobar una nueva.
const DEFAULT_GRAPH_VERSION = 'v25.0';
const MAX_GRAPH_MAJOR = 26;
const REQUIRED_ENV = ['DATABASE_URL', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_TEMPLATE_NAME'];
const DEFAULT_BILLING_DAYS = 30;

function graphVersion() {
  const match = String(process.env.WHATSAPP_GRAPH_VERSION || '').trim().match(/^v(\d+)\.0$/);
  return match && Number(match[1]) >= 20 && Number(match[1]) <= MAX_GRAPH_MAJOR ? match[0] : DEFAULT_GRAPH_VERSION;
}

function missingConfig() {
  return REQUIRED_ENV.filter(key => !process.env[key]);
}

function argentinaToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const part = Object.fromEntries(parts.map(({type, value}) => [type, value]));
  return `${part.year}-${part.month}-${part.day}`;
}

function isISODate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function addDays(iso, days) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function daysBetween(start, end) {
  const [sy, sm, sd] = start.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86400000);
}

function dueDateFor(student) {
  if (!isISODate(student.lastPayment)) return '';
  return addDays(student.lastPayment, Math.max(1, Number(student.billingDays) || DEFAULT_BILLING_DAYS));
}

// Mismo criterio que la app: se avisa cuando el atraso SUPERA el valor configurado.
// 0 = se avisa al día siguiente del vencimiento.
function reminderThreshold(settings = {}) {
  const fromApp = Number(settings.reminderDays);
  const fromEnv = Number(process.env.WHATSAPP_REMINDER_DAYS);
  const value = Number.isFinite(fromApp) && settings.reminderDays !== '' && settings.reminderDays != null ? fromApp
    : Number.isFinite(fromEnv) && process.env.WHATSAPP_REMINDER_DAYS ? fromEnv : 14;
  return Math.max(0, Math.min(180, Math.round(value)));
}

// Los parámetros de una plantilla no admiten saltos de línea, tabulaciones ni más de 4 espacios seguidos.
function templateText(value, fallback) {
  const text = String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return (text || fallback).slice(0, 60);
}

async function sendTemplate({phone, name, overdueDays, fetchImpl = fetch}) {
  const response = await fetchImpl(`https://graph.facebook.com/${graphVersion()}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: phone,
      type: 'template',
      template: {
        name: process.env.WHATSAPP_TEMPLATE_NAME,
        language: {code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'es_AR'},
        components: [{
          type: 'body',
          parameters: [
            {type: 'text', text: templateText(name, 'alumno/a')},
            {type: 'text', text: String(overdueDays)},
            {type: 'text', text: templateText(process.env.WHATSAPP_BUSINESS_NAME, 'Lubox Cross')}
          ]
        }]
      }
    })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(describeMetaError(body.error) || `WhatsApp API respondió ${response.status}`);
    error.code = body.error?.code;
    throw error;
  }
  return body;
}

const META_HINTS = {
  190: 'El token de acceso venció o no es válido. Generá un token permanente (usuario del sistema).',
  100: 'Parámetro inválido. Revisá el Phone Number ID y la versión de la API.',
  131030: 'El número no está en la lista de destinatarios de prueba de Meta.',
  131026: 'El número no tiene WhatsApp o no puede recibir el mensaje.',
  131047: 'Pasaron más de 24 h desde la última respuesta: hay que usar una plantilla aprobada.',
  131049: 'Meta no entregó el mensaje para cuidar la experiencia del usuario. Se reintenta en otro ciclo.',
  131050: 'El alumno dejó de aceptar mensajes de marketing de este negocio.',
  132000: 'La cantidad de parámetros no coincide con la plantilla (deben ser 3).',
  132001: 'La plantilla no existe o no está aprobada en ese idioma (es_AR).',
  133010: 'El número de WhatsApp Business no está registrado en Cloud API (si es nuevo, Meta puede tardar unos minutos en activarlo).'
};

function describeMetaError(error) {
  if (!error) return '';
  const code = error.code;
  const base = error.error_data?.details || error.message || error.title || 'Error de WhatsApp';
  const prefix = code && !String(base).includes(`#${code}`) ? `(#${code})` : '';
  return [prefix, base, META_HINTS[code] ? `— ${META_HINTS[code]}` : ''].filter(Boolean).join(' ');
}

// En modo de prueba, Meta guarda los celulares argentinos de la lista de destinatarios sin el 9
// (54 379 …) y rechaza el formato 549 con el error 131030. En ese caso se reintenta una vez
// sin el 9. Con números reales en producción ese error no aparece, así que no cambia nada.
async function sendWithArgentinaFallback({phone, name, overdueDays, fetchImpl}) {
  try {
    return await sendTemplate({phone, name, overdueDays, fetchImpl});
  } catch (error) {
    if (error.code !== 131030 || !/^549\d{10}$/.test(phone)) throw error;
    return sendTemplate({phone: `54${phone.slice(3)}`, name, overdueDays, fetchImpl});
  }
}

async function readState(sql) {
  const rows = await sql`select data, updated_at from public.gym_state where id = 'lubox' limit 1`;
  return rows[0] || null;
}

async function reserveReminder(sql, student, dueDate, phone, overdueDays) {
  const rows = await sql`
    insert into public.whatsapp_reminder_log (student_id, student_name, phone, due_date, overdue_days, status, updated_at)
    values (${student.id}, ${student.name || ''}, ${phone}, ${dueDate}::date, ${overdueDays}, 'pending', now())
    on conflict (student_id, due_date) do update
      set status = 'pending', updated_at = now(), error = null,
          student_name = excluded.student_name, phone = excluded.phone, overdue_days = excluded.overdue_days
      where public.whatsapp_reminder_log.status = 'failed'
         or (public.whatsapp_reminder_log.status = 'pending' and public.whatsapp_reminder_log.updated_at < now() - interval '1 hour')
    returning id`;
  return rows.length > 0;
}

async function markSent(sql, studentId, dueDate, messageId) {
  await sql`update public.whatsapp_reminder_log
    set status = 'sent', sent_at = now(), provider_message_id = ${messageId}, error = null,
        delivery_status = 'accepted', delivery_updated_at = now(), updated_at = now()
    where student_id = ${studentId} and due_date = ${dueDate}::date`;
}

async function markFailed(sql, studentId, dueDate, message) {
  await sql`update public.whatsapp_reminder_log set status = 'failed', error = ${message}, updated_at = now()
    where student_id = ${studentId} and due_date = ${dueDate}::date`;
}

// Revisa todos los alumnos y manda la plantilla a los que superaron el plazo.
// Un aviso por vencimiento: al registrar el próximo pago cambia la fecha y empieza otro ciclo.
async function runReminders(sql, {now = new Date(), fetchImpl = fetch, limit = 200} = {}) {
  const row = await readState(sql);
  if (!row) return {ok: true, sent: 0, failed: 0, skipped: 'Todavía no hay datos guardados en Neon.', results: []};
  const data = row.data || {};
  const settings = data.settings || {};
  if (!settings.whatsappRemindersEnabled) {
    return {ok: true, sent: 0, failed: 0, skipped: 'Los recordatorios están desactivados en la app.', results: []};
  }

  const threshold = reminderThreshold(settings);
  const today = argentinaToday(now);
  const students = Array.isArray(data.students) ? data.students : [];
  const results = [];
  let sent = 0;
  let failed = 0;

  for (const student of students) {
    if (sent + failed >= limit) break;
    if (!student || !student.id || student.active === false) continue;
    const dueDate = dueDateFor(student);
    if (!dueDate) continue;
    const overdueDays = daysBetween(dueDate, today);
    if (overdueDays <= threshold) continue;
    const base = {studentId: student.id, name: student.name || '', dueDate, overdueDays};
    if (student.manualReminder && student.manualReminder.dueDate === dueDate) { results.push({...base, result: 'avisado-a-mano'}); continue; }
    if (student.skipReminder && student.skipReminder.dueDate === dueDate) { results.push({...base, result: 'no-avisar'}); continue; }
    if (!student.whatsappOptIn) { results.push({...base, result: 'sin-consentimiento'}); continue; }
    const phone = normalizePhone(student.phone);
    if (!phone) { results.push({...base, result: 'telefono-invalido'}); continue; }

    try {
      if (!await reserveReminder(sql, student, dueDate, phone, overdueDays)) {
        results.push({...base, result: 'ya-avisado'});
        continue;
      }
      const response = await sendWithArgentinaFallback({phone, name: student.name, overdueDays, fetchImpl});
      await markSent(sql, student.id, dueDate, response.messages?.[0]?.id || null);
      sent += 1;
      results.push({...base, result: 'enviado'});
    } catch (error) {
      failed += 1;
      await markFailed(sql, student.id, dueDate, error.message).catch(() => {});
      results.push({...base, result: 'error', error: error.message});
    }
  }
  return {ok: failed === 0, sent, failed, threshold, today, results};
}

// ---- Webhook de Meta (estados de entrega y bajas) ----

function verifySignature(rawBody, header) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) return true; // sin secreto configurado no se puede validar (se avisa en el panel)
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const received = header.slice(7);
  return received.length === expected.length && crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
}

const OPT_OUT_WORDS = new Set(['baja', 'stop', 'no enviar', 'no quiero recibir mensajes', 'cancelar avisos']);

function isOptOut(text) {
  const clean = String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]/g, '').trim();
  return OPT_OUT_WORDS.has(clean);
}

async function applyStatus(sql, status) {
  if (!status?.id) return;
  const error = status.errors?.[0] ? describeMetaError(status.errors[0]) : null;
  const state = String(status.status || '');
  const timestamp = Number(status.timestamp) ? new Date(Number(status.timestamp) * 1000).toISOString() : new Date().toISOString();
  // Los estados pueden llegar desordenados: no se retrocede de "read" a "delivered".
  await sql`update public.whatsapp_reminder_log
    set delivery_status = ${state}, delivery_error = ${error}, delivery_updated_at = ${timestamp}::timestamptz,
        status = case when ${state} = 'failed' then 'failed' else status end,
        error = case when ${state} = 'failed' then ${error} else error end,
        updated_at = now()
    where provider_message_id = ${status.id}
      and not (delivery_status = 'read' and ${state} in ('sent', 'delivered'))
      and not (delivery_status = 'delivered' and ${state} = 'sent')`;
}

async function applyOptOut(sql, fromPhone) {
  const phone = normalizePhone(`+${fromPhone}`);
  if (!phone) return 0;
  const row = await readState(sql);
  if (!row?.data?.students) return 0;
  let changed = 0;
  const students = row.data.students.map(student => {
    if (student.whatsappOptIn && normalizePhone(student.phone) === phone) {
      changed += 1;
      return {...student, whatsappOptIn: false, whatsappOptOutAt: new Date().toISOString().slice(0, 10)};
    }
    return student;
  });
  if (!changed) return 0;
  await sql`update public.gym_state set data = ${JSON.stringify({...row.data, students})}::jsonb, updated_at = now()
    where id = 'lubox' and date_trunc('milliseconds', updated_at) = ${new Date(row.updated_at).toISOString()}::timestamptz`;
  return changed;
}

async function handleWebhookPayload(sql, payload) {
  let statuses = 0;
  let optOuts = 0;
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      for (const status of value.statuses || []) { await applyStatus(sql, status); statuses += 1; }
      for (const message of value.messages || []) {
        const text = message.text?.body || message.button?.text || message.interactive?.button_reply?.title || '';
        if (message.from && isOptOut(text)) optOuts += await applyOptOut(sql, message.from);
      }
    }
  }
  return {statuses, optOuts};
}

module.exports = {
  DEFAULT_GRAPH_VERSION, graphVersion, missingConfig, argentinaToday, addDays, daysBetween, dueDateFor,
  reminderThreshold, sendTemplate, describeMetaError, runReminders, verifySignature, handleWebhookPayload, isOptOut
};
