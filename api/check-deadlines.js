import { runDeadlineCheck } from '../src/check-deadlines.mjs';

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.authorization || '';
  const given = req.headers['x-cron-secret'] || auth.replace(/^Bearer\s+/i, '');
  if (!secret || given !== secret) return res.status(401).json({ ok: false, error: 'Não autorizado.' });
  try {
    return res.status(200).json(await runDeadlineCheck());
  } catch (error) {
    return res.status(500).json({ ok: false, error: String(error.message || error) });
  }
}
