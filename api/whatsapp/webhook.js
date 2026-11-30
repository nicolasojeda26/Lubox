const {getReadySql} = require('../../lib/db');
const {verifySignature, handleWebhookPayload} = require('../../lib/whatsapp');
const {timingSafeEqual} = require('../../lib/auth');

async function readRawBody(req) {
  if (typeof req.rawBody === 'string' || Buffer.isBuffer(req.rawBody)) return Buffer.from(req.rawBody);
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

// Webhook de WhatsApp Cloud API: Meta informa si cada aviso se entregó, se leyó o falló,
// y los mensajes entrantes (quien responde BAJA deja de recibir avisos).
module.exports = async (req, res) => {
  if (req.method === 'GET') {
    const token = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    const query = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
    if (token && query['hub.mode'] === 'subscribe' && timingSafeEqual(query['hub.verify_token'] || '', token)) {
      res.setHeader('Content-Type', 'text/plain');
      return res.status(200).send(String(query['hub.challenge'] || ''));
    }
    return res.status(403).send('Forbidden');
  }
  if (req.method !== 'POST') return res.status(405).json({error: 'Method not allowed'});

  let raw;
  try { raw = await readRawBody(req); } catch { raw = Buffer.alloc(0); }
  if (!raw.length && req.body) raw = Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
  if (!verifySignature(raw, req.headers['x-hub-signature-256'])) return res.status(401).json({error: 'Invalid signature'});

  let payload;
  try { payload = JSON.parse(raw.toString('utf8') || '{}'); } catch { return res.status(400).json({error: 'Invalid JSON'}); }
  try {
    const result = await handleWebhookPayload(await getReadySql(), payload);
    return res.status(200).json({received: true, ...result});
  } catch (error) {
    // Respondemos 500 para que Meta reintente más tarde.
    console.error('WhatsApp webhook failed:', error.message);
    return res.status(500).json({error: 'Webhook processing failed'});
  }
};
