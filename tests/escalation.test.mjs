import test from 'node:test';
import assert from 'node:assert/strict';
import { computeState, dueStages, alertMessage } from '../src/escalation.mjs';

// 2026-12-17 is winter time in Lisbon (UTC+0), so UTC times match local times.
const at = time => new Date(`2026-12-17T${time}:00Z`);
const base = { deadline: '11:00', graceMinutes: 60, reminderMinutes: 60 };

test('antes do lembrete está à espera', () => {
  assert.equal(computeState({ ...base, now: at('09:30') }).status, 'waiting');
});
test('na janela de lembrete avisa primeiro a própria pessoa', () => {
  assert.deepEqual(dueStages({ ...base, now: at('10:30') }), ['reminder']);
});
test('depois da hora limite entra em tolerância sem alertar contactos', () => {
  assert.equal(computeState({ ...base, now: at('11:30') }).status, 'grace');
  assert.ok(!dueStages({ ...base, now: at('11:30') }).includes('contact1'));
});
test('após tolerância alerta a primeira pessoa', () => {
  assert.ok(dueStages({ ...base, now: at('12:01') }).includes('contact1'));
  assert.ok(!dueStages({ ...base, now: at('12:01') }).includes('contact2'));
});
test('segunda pessoa só entra depois do atraso adicional', () => {
  assert.ok(dueStages({ ...base, now: at('13:01') }).includes('contact2'));
});
test('confirmação e pausa impedem escalada', () => {
  assert.deepEqual(dueStages({ ...base, now: at('14:00'), checkedToday: true }), []);
  assert.deepEqual(dueStages({ ...base, now: at('14:00'), pausedUntil: '2026-12-20' }), []);
});
test('mensagem ao contacto é discreta e menciona 112', () => {
  const msg = alertMessage({ stage: 'contact1', name: 'Maria' });
  assert.match(msg.text, /explicação simples/);
  assert.match(msg.text, /112/);
});
