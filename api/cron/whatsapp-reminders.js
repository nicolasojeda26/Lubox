const {getReadySql} = require('../../lib/db');
const {missingConfig, runReminders} = require('../../lib/whatsapp');
const {timingSafeEqual} = require('../../lib/auth');

// Vercel Cron llama este endpoint todos los días con "Authorization: Bearer <CRON_SECRET>".
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({error: 'Method not allowed'});
  if (!process.env.CRON_SECRET || !timingSafeEqual(req.headers.authorization || '', `Bearer ${process.env.CRON_SECRET}`)) {
    return res.status(401).json({error: 'Unauthorized'});
  }
  const missing = missingConfig();
  if (missing.length) {
    console.error('Recordatorios sin configurar. Faltan:', missing.join(', '));
    return res.status(503).json({error: 'WhatsApp reminders are not configured', missing});
  }
  try {
    const summary = await runReminders(await getReadySql());
    console.log('Recordatorios WhatsApp:', JSON.stringify({sent: summary.sent, failed: summary.failed, skipped: summary.skipped}));
    summary.results?.filter(r => r.result === 'error').forEach(r => console.error(`Aviso a ${r.studentId} falló: ${r.error}`));
    return res.status(summary.failed ? 207 : 200).json(summary);
  } catch (error) {
    console.error('Reminder job failed:', error.message);
    return res.status(500).json({error: 'Reminder job failed', detail: error.message});
  }
};
