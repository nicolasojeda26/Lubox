const {hasAdminSession} = require('../../lib/auth');
const {getReadySql} = require('../../lib/db');
const {missingConfig, graphVersion, reminderThreshold} = require('../../lib/whatsapp');

// Estado de la conexión (sin mostrar ningún secreto) y últimos avisos enviados.
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({error: 'Method not allowed'});
  if (!hasAdminSession(req)) return res.status(401).json({error: 'Iniciá sesión para acceder a Lubox.'});
  const missing = missingConfig();
  const config = {
    configured: missing.length === 0,
    missing,
    graphVersion: graphVersion(),
    template: process.env.WHATSAPP_TEMPLATE_NAME || '',
    language: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'es_AR',
    cronSecret: Boolean(process.env.CRON_SECRET),
    webhook: Boolean(process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN),
    webhookSigned: Boolean(process.env.WHATSAPP_APP_SECRET)
  };
  if (!process.env.DATABASE_URL) return res.status(200).json({config, log: []});
  try {
    const sql = await getReadySql();
    const [stateRows, log] = await Promise.all([
      sql`select data->'settings' as settings from public.gym_state where id = 'lubox' limit 1`,
      sql`select student_id, student_name, due_date::text as due_date, overdue_days, status, sent_at, error,
                 delivery_status, delivery_error, updated_at
          from public.whatsapp_reminder_log order by updated_at desc limit 50`
    ]);
    config.threshold = reminderThreshold(stateRows[0]?.settings || {});
    return res.status(200).json({config, log});
  } catch (error) {
    console.error('WhatsApp status failed:', error.message);
    return res.status(500).json({config, log: [], error: 'No se pudo leer el registro de avisos.'});
  }
};
