import { runDeadlineCheck } from '../../src/check-deadlines.mjs';

export default async (req) => {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get('x-cron-secret') || (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!secret || given !== secret) return Response.json({ ok: false, error: 'Não autorizado.' }, { status: 401 });
  try { return Response.json(await runDeadlineCheck()); }
  catch (error) { return Response.json({ ok: false, error: String(error.message || error) }, { status: 500 }); }
};
