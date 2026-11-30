const {hasAdminSession} = require('../../lib/auth');
const {getReadySql} = require('../../lib/db');
const {missingConfig, runReminders} = require('../../lib/whatsapp');

// Botón "Revisar y enviar ahora" del panel: hace lo mismo que el cron diario.
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({error: 'Method not allowed'});
  if (!hasAdminSession(req)) return res.status(401).json({error: 'Iniciá sesión para acceder a Lubox.'});
  const missing = missingConfig();
  if (missing.length) return res.status(503).json({error: `Falta configurar en Vercel: ${missing.join(', ')}`, missing});
  try {
    const summary = await runReminders(await getReadySql());
    return res.status(200).json(summary);
  } catch (error) {
    console.error('Manual reminder run failed:', error.message);
    return res.status(500).json({error: 'No se pudo completar la revisión de avisos.'});
  }
};
