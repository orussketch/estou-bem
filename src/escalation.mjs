export function localParts(now = new Date(), timeZone = 'Europe/Lisbon') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const get = type => parts.find(p => p.type === type)?.value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute'))
  };
}

export function timeToMinutes(value = '11:00') {
  const [h, m] = String(value).slice(0, 5).split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 660;
  return Math.min(1439, Math.max(0, h * 60 + m));
}

export function computeState({
  now = new Date(), timeZone = 'Europe/Lisbon', deadline = '11:00',
  graceMinutes = 60, reminderMinutes = 60, pausedUntil = null,
  checkedToday = false, secondContactDelayMinutes = 60
} = {}) {
  const local = localParts(now, timeZone);
  const deadlineMinutes = timeToMinutes(deadline);
  const graceEnd = deadlineMinutes + Math.max(0, Number(graceMinutes) || 0);
  const secondAt = graceEnd + Math.max(0, Number(secondContactDelayMinutes) || 0);
  let status = 'waiting';
  if (pausedUntil && pausedUntil >= local.date) status = 'paused';
  else if (checkedToday) status = 'confirmed';
  else if (local.minutes >= secondAt) status = 'alert2';
  else if (local.minutes >= graceEnd) status = 'alert1';
  else if (local.minutes >= deadlineMinutes) status = 'grace';
  else if (local.minutes >= deadlineMinutes - Math.max(0, Number(reminderMinutes) || 0)) status = 'reminder';
  return { status, localDate: local.date, localMinutes: local.minutes, deadlineMinutes, graceEnd, secondAt };
}

export function dueStages(input = {}) {
  const state = computeState(input);
  if (['paused', 'confirmed', 'waiting'].includes(state.status)) return [];
  if (state.status === 'reminder') return ['reminder'];
  if (state.status === 'grace') return ['reminder', 'grace'];
  if (state.status === 'alert1') return ['reminder', 'grace', 'contact1'];
  return ['reminder', 'grace', 'contact1', 'contact2'];
}

export function alertMessage({ stage, name = 'A pessoa', deadline = '11:00', appUrl = '' }) {
  const safeName = String(name || 'A pessoa').trim() || 'A pessoa';
  if (stage === 'reminder') return {
    subject: 'Estou bem — confirmação de hoje',
    text: `Olá ${safeName}. Ainda não confirmaste hoje no «Estou bem». Se estiveres bem, toca no botão quando puderes. Hora limite: ${deadline}. ${appUrl}`.trim()
  };
  if (stage === 'grace') return {
    subject: 'Estou bem — ainda falta a confirmação de hoje',
    text: `Olá ${safeName}. Passou a tua hora limite (${deadline}) e ainda não há confirmação. Se estiveres bem, confirma agora para evitar preocupar as tuas pessoas de confiança. ${appUrl}`.trim()
  };
  return {
    subject: `Estou bem — ${safeName} ainda não confirmou hoje`,
    text: `Olá. És uma pessoa de confiança de ${safeName} no «Estou bem». A confirmação de hoje ainda não foi feita depois da hora combinada (${deadline}) e do tempo de tolerância. Isto pode ter uma explicação simples. Se puderes, tenta falar com ${safeName}. Se houver sinais de emergência, liga 112.`
  };
}
