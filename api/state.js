const {hasAdminSession} = require('../lib/auth');
const {getReadySql} = require('../lib/db');

function validState(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  if (!Array.isArray(body.students) || !Array.isArray(body.payments) || !body.settings || typeof body.settings !== 'object') return false;
  const ids = new Set();
  for (const s of body.students) {
    if (!s || typeof s.id !== 'string' || !s.id || typeof s.name !== 'string' || ids.has(s.id)) return false;
    ids.add(s.id);
  }
  return body.payments.every(p => p && typeof p.id === 'string' && typeof p.studentId === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.date || ''));
}

// GET devuelve los datos y su versión. PUT guarda solo si nadie los cambió mientras tanto
// (otro dispositivo o una baja por WhatsApp); si no, responde 409 con la versión vigente.
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'PUT'].includes(req.method)) return res.status(405).json({error: 'Method not allowed'});
  if (!hasAdminSession(req)) return res.status(401).json({error: 'Iniciá sesión para acceder a Lubox.'});

  try {
    const sql = await getReadySql();
    if (req.method === 'GET') {
      const rows = await sql`select data, updated_at from public.gym_state where id = 'lubox' limit 1`;
      return res.status(200).json({data: rows[0]?.data || null, version: rows[0] ? new Date(rows[0].updated_at).toISOString() : null});
    }

    // Compatibilidad: versiones anteriores de la app mandaban el estado directo, sin {data, baseVersion}.
    const wrapped = req.body && req.body.data && typeof req.body.data === 'object';
    const data = wrapped ? req.body.data : req.body;
    const baseVersion = wrapped ? req.body.baseVersion ?? null : undefined;
    if (!validState(data)) return res.status(400).json({error: 'Datos inválidos.'});
    const {demo, ...clean} = data;
    const json = JSON.stringify(clean);
    if (json.length > 4_000_000) return res.status(413).json({error: 'Los datos superan el tamaño permitido.'});

    let rows;
    if (baseVersion === undefined) {
      rows = await sql`insert into public.gym_state (id, data, updated_at) values ('lubox', ${json}::jsonb, now())
        on conflict (id) do update set data = excluded.data, updated_at = now() returning updated_at`;
    } else if (baseVersion === null) {
      rows = await sql`insert into public.gym_state (id, data, updated_at) values ('lubox', ${json}::jsonb, now())
        on conflict (id) do nothing returning updated_at`;
    } else {
      rows = await sql`update public.gym_state set data = ${json}::jsonb, updated_at = now()
        where id = 'lubox' and date_trunc('milliseconds', updated_at) = ${baseVersion}::timestamptz returning updated_at`;
    }
    if (!rows.length) {
      const current = await sql`select data, updated_at from public.gym_state where id = 'lubox' limit 1`;
      return res.status(409).json({
        error: 'Los datos cambiaron desde otro dispositivo.',
        data: current[0]?.data || null,
        version: current[0] ? new Date(current[0].updated_at).toISOString() : null
      });
    }
    return res.status(200).json({saved: true, version: new Date(rows[0].updated_at).toISOString()});
  } catch (error) {
    console.error('Lubox state API error:', error.message);
    return res.status(500).json({error: 'No se pudo acceder a la base de datos.'});
  }
};
