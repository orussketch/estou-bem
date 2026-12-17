import { computeState, dueStages, alertMessage } from './escalation.mjs';
import { listSubscriptions, sendPushToSubscriptions } from './push-service.mjs';

const env = process.env;
const configured = Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
const emailConfigured = Boolean(env.ALERT_FROM_EMAIL && ((env.MAILJET_API_KEY && env.MAILJET_SECRET_KEY) || env.BREVO_API_KEY || env.RESEND_API_KEY));

async function sb(path, options = {}) {
  const res = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}${path}`, {
    ...options,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}

async function sendEmail(to, subject, text) {
  if (!emailConfigured) return { status: 'dry_run', detail: 'Email não configurado; nada foi enviado.' };
  if (env.MAILJET_API_KEY && env.MAILJET_SECRET_KEY) {
    const auth = Buffer.from(`${env.MAILJET_API_KEY}:${env.MAILJET_SECRET_KEY}`).toString('base64');
    const res = await fetch('https://api.mailjet.com/v3.1/send', {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        Messages: [{
          From: { Email: env.ALERT_FROM_EMAIL, Name: env.ALERT_FROM_NAME || 'Estou bem' },
          To: [{ Email: to }],
          Subject: subject,
          TextPart: text
        }]
      })
    });
    if (!res.ok) throw new Error(`Email ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return { status: 'sent', detail: 'Email aceite pela Mailjet.' };
  }
  if (env.BREVO_API_KEY) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: env.ALERT_FROM_NAME || 'Estou bem', email: env.ALERT_FROM_EMAIL },
        to: [{ email: to }],
        subject,
        textContent: text
      })
    });
    if (!res.ok) throw new Error(`Email ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return { status: 'sent', detail: 'Email aceite pela Brevo.' };
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.ALERT_FROM_EMAIL, to: [to], subject, text })
  });
  if (!res.ok) throw new Error(`Email ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return { status: 'sent', detail: 'Email aceite pelo Resend.' };
}

export async function runDeadlineCheck(now = new Date()) {
  if (!configured) return { ok: true, configured: false, message: 'Supabase não configurado; nada foi lido nem enviado.' };
  const profiles = await sb('/rest/v1/profiles?select=*');
  const summary = { ok: true, configured: true, emailConfigured, profiles: profiles.length, actions: [] };

  for (const profile of profiles) {
    const state = computeState({
      now, timeZone: profile.timezone || 'Europe/Lisbon',
      deadline: String(profile.deadline_time || '11:00').slice(0, 5),
      graceMinutes: profile.grace_minutes, reminderMinutes: profile.reminder_minutes,
      pausedUntil: profile.paused_until
    });
    const checkins = await sb(`/rest/v1/checkins?user_id=eq.${profile.id}&local_date=eq.${state.localDate}&select=id`);
    const stages = dueStages({
      now, timeZone: profile.timezone || 'Europe/Lisbon',
      deadline: String(profile.deadline_time || '11:00').slice(0, 5),
      graceMinutes: profile.grace_minutes, reminderMinutes: profile.reminder_minutes,
      pausedUntil: profile.paused_until, checkedToday: checkins.length > 0
    });
    if (!stages.length) continue;
    const contacts = await sb(`/rest/v1/contacts?user_id=eq.${profile.id}&consent_status=eq.accepted&select=*&order=priority.asc`);

    for (const stage of stages) {
      const isContactStage = stage === 'contact1' || stage === 'contact2';
      const contact = stage === 'contact1' ? contacts.find(c => c.priority === 1)
        : stage === 'contact2' ? contacts.find(c => c.priority === 2) : null;
      if (isContactStage && !contact) {
        summary.actions.push({ user: profile.id, stage, status: 'skipped_no_recipient_or_consent' });
        continue;
      }
      const recipient = contact?.email || (!isContactStage ? profile.email : null);
      // Canal push: subscrições do utilizador (lembretes) ou da conta da
      // pessoa de confiança aceite (contact_user_id), com fallback para
      // subscrições antigas ligadas ao contacto. Se a migration push ainda
      // não foi executada, segue só com email.
      let subscriptions = [];
      let pushAvailable = true;
      try {
        subscriptions = await listSubscriptions(sb,
          isContactStage
            ? { userId: contact.contact_user_id || null, contactId: contact.id }
            : { userId: profile.id });
      } catch { pushAvailable = false; }
      const emailAvailable = Boolean(emailConfigured && recipient);
      if (!subscriptions.length && !emailAvailable) {
        // Sem canal: não reserva evento, para enviar se um canal surgir hoje.
        summary.actions.push({
          user: profile.id, stage,
          status: pushAvailable ? 'skipped_no_channel' : 'skipped_push_unavailable_no_email'
        });
        continue;
      }
      // Reserva idempotente: se já existir evento para este dia/etapa, não repete.
      const inserted = await sb('/rest/v1/alert_events?on_conflict=user_id,local_date,stage', {
        method: 'POST',
        headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
        body: JSON.stringify({ user_id: profile.id, contact_id: contact?.id || null, local_date: state.localDate, stage })
      });
      if (!inserted.length) {
        summary.actions.push({ user: profile.id, stage, status: 'already_recorded' });
        continue;
      }
      const event = inserted[0];
      try {
        const msg = alertMessage({ stage, name: profile.display_name || 'A pessoa', deadline: String(profile.deadline_time).slice(0, 5), appUrl: env.APP_URL || '' });
        let pushResult = { attempted: 0, sent: 0, removed: 0, failed: 0 };
        if (subscriptions.length) {
          try {
            pushResult = await sendPushToSubscriptions(sb, subscriptions, {
              title: msg.subject, body: msg.text,
              url: env.APP_URL || '/', tag: `estou-bem-${stage}-${state.localDate}`
            }, { env, urgency: isContactStage ? 'high' : 'normal' });
          } catch { pushResult.failed = subscriptions.length; }
        }
        let emailStatus = 'sem_email';
        if (emailAvailable) {
          try {
            const emailResult = await sendEmail(recipient, msg.subject, msg.text);
            emailStatus = emailResult.status;
          } catch { emailStatus = 'failed'; }
        }
        const sent = pushResult.sent > 0 || emailStatus === 'sent';
        const status = sent ? 'sent' : 'failed';
        const detail = `push: ${pushResult.sent}/${pushResult.attempted} enviados`
          + (pushResult.removed ? `, ${pushResult.removed} subscrições expiradas removidas` : '')
          + `; email: ${emailStatus}`;
        await sb(`/rest/v1/alert_events?id=eq.${event.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status, detail, sent_at: sent ? new Date().toISOString() : null })
        });
        summary.actions.push({ user: profile.id, stage, status, push: pushResult, email: emailStatus });
      } catch (error) {
        await sb(`/rest/v1/alert_events?id=eq.${event.id}`, {
          method: 'PATCH', body: JSON.stringify({ status: 'failed', detail: String(error.message).slice(0, 500) })
        });
        summary.actions.push({ user: profile.id, stage, status: 'failed' });
      }
    }
  }
  return summary;
}
