import { postponeReview, reviewAgenda, weeklyReview } from '../dist/agenda.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { demoContent } from '../dist/demo-content.js';
import { estimatedRM, finishReview } from '../dist/model.js';
import { applyStateChanges, stateChanges } from '../dist/state-changes.js';
import { updateWorkspace, view } from '../workspace-state.mjs';

test('un parche de serie conserva las fichas ajenas y rechaza cambios de la pauta', () => {
  const data = { version: 1, ...demoContent() };
  const client = data.clients[2];
  const session = { data, access: { role: 'client', clientId: client.id, email: client.email } };
  const current = view(session).data;
  const path = ['clients', 0, 'week', 'exercises', 0, 'sets', 0, 'reps'];
  const modified = updateWorkspace(session, { changes: [{ path, value: '10' }] }, 'coach@example.test');
  assert.equal(modified.clients[2].week.exercises[0].sets[0].reps, '10');
  assert.deepEqual(modified.clients[0], data.clients[0]);
  assert.throws(() => updateWorkspace(session, {
    changes: [{ path: ['clients', 0, 'week', 'exercises', 0, 'target'], value: '90' }]
  }, 'coach@example.test'));
  assert.throws(() => applyStateChanges(current, [{ path: ['clients', '__proto__', 'x'], value: 1 }]));
});

test('la revisión archiva la carga anterior y aplica las decisiones a la nueva semana', () => {
  const data = { version: 1, ...demoContent() };
  const next = structuredClone(data);
  const client = next.clients[0];
  const old = client.week.exercises[0].target;
  const decisions = new Map(client.week.exercises.map((exercise, index) => [
    exercise.id, { action: index === 0 ? 'increase' : 'keep', target: index === 0 ? '15' : exercise.target }
  ]));
  assert.throws(() => finishReview(client, '', new Map()), /todos los ejercicios/);
  finishReview(client, 'Carga revisada', decisions);
  const changes = stateChanges(data, next);
  assert.ok(changes.some(change => Object.hasOwn(change, 'prepend')));
  assert.deepEqual(applyStateChanges(data, changes), next);
  assert.equal(client.history[0].exercises[0].target, old);
  assert.equal(client.week.exercises[0].target, '15');
  assert.equal(client.week.exercises[0].sets[0].weight, '');
  assert.equal(estimatedRM({ weight: '60', reps: '10', rir: '2' }), 84);
  assert.equal(estimatedRM({ weight: '60', reps: '15', rir: '0' }), null);
  assert.equal(estimatedRM({ weight: '60', reps: '10', rir: '' }), null);
  assert.equal(estimatedRM({ weight: '60', reps: '1', rir: '0' }), 60);
});

test('la tarifa asignada conserva sus condiciones y el cliente solo ve su plan', () => {
  const data = { version: 1, ...demoContent() };
  const coach = { role: 'coach', email: 'coach@example.test' };
  const input = structuredClone(data);
  const plan = { id: 'plan-test', name: 'Seguimiento', priceCents: 5000, period: 'month', includes: ['Rutina y revisión semanal'] };
  input.plans = [plan];
  input.clients[0].subscription = { id: plan.id, priceCents: 1 };
  input.rmSettings = { formula: 'brzycki', includeRir: false, maxReps: 10 };
  const assigned = updateWorkspace({ data, access: coach }, input, coach.email);
  assert.deepEqual(assigned.clients[0].subscription, plan);
  const changed = structuredClone(assigned);
  changed.plans[0].priceCents = 6000;
  const saved = updateWorkspace({ data: assigned, access: coach }, changed, coach.email);
  assert.equal(saved.clients[0].subscription.priceCents, 5000);
  const projection = view({ data: saved, access: { role: 'client', clientId: saved.clients[0].id } }).data;
  assert.deepEqual(projection.plans, []);
  assert.equal(projection.clients[0].subscription.priceCents, 5000);
  assert.equal(estimatedRM({ weight: '60', reps: '10', rir: '' }, projection.rmSettings), 80);
  assert.throws(() => updateWorkspace({ data: saved, access: { role: 'client', clientId: saved.clients[0].id } }, {
    changes: [{ path: ['clients', 0, 'subscription', 'priceCents'], value: 1 }]
  }, coach.email));
});

test('el entrenador puede guardar un catálogo y añadir más de treinta prestaciones a una tarifa', () => {
  const data = { version: 1, ...demoContent() };
  const catalogEntry = { id: 'catalog-1', name: 'Remo con barra', group: 'Espalda', coachNote: 'Mantén el control.', videoId: '' };
  const plan = { id: 'plan-many', name: 'Completo', priceCents: 5000, period: 'month',
    includes: Array.from({ length: 35 }, (_, index) => 'Prestación ' + (index + 1)) };
  const coach = { role: 'coach', email: 'coach@example.test' };
  const next = { ...data, exerciseCatalog: [catalogEntry], plans: [plan] };
  const saved = updateWorkspace({ data, access: coach }, { changes: stateChanges(data, next) }, coach.email);
  assert.deepEqual(saved.exerciseCatalog, [catalogEntry]);
  assert.deepEqual(saved.plans[0].includes, plan.includes);
  const member = { role: 'client', clientId: saved.clients[0].id };
  assert.equal(view({ data: saved, access: member }).data.exerciseCatalog, undefined);
});

test('el cliente recibe solo los vídeos de su rutina actual', () => {
  const data = { version: 1, ...demoContent() };
  const client = data.clients[2];
  const exercise = client.week.exercises[0];
  const archived = client.history[0].exercises[0];
  exercise.videoId = 'current-video';
  archived.videoId = 'past-video';
  data.resources.push(
    { id: 'current-video', type: 'video', link: '/api/videos/current.mp4' },
    { id: 'past-video', type: 'video', link: '/api/videos/past.mp4' },
    { id: 'nutrition', type: 'nutrition', link: 'https://example.test' }
  );
  const session = { data, access: { role: 'client', clientId: client.id } };
  const projected = view(session).data;
  assert.deepEqual(projected.resources.map(item => item.id), ['current-video']);
  const path = ['clients', 0, 'week', 'exercises', 0, 'sets', 0, 'reps'];
  assert.equal(updateWorkspace(session, { changes: [{ path, value: '10' }] }, 'coach@example.test')
    .clients[2].week.exercises[0].sets[0].reps, '10');
});

test('el entrenador puede elegir otro ejercicio del catálogo mientras la serie no tenga registros', () => {
  const data = { version: 1, ...demoContent() };
  const coach = { role: 'coach', email: 'coach@example.test' };
  const session = { data, access: coach };
  data.clients[0].week.status = 'active';
  const exercise = data.clients[0].week.exercises[0];
  exercise.comment = '';
  for (const set of exercise.sets) Object.assign(set, { weight: '', reps: '', rir: '', rpe: '', done: false });
  const path = ['clients', 0, 'week', 'exercises', 0];
  const changed = updateWorkspace(session, { changes: [{ path: [...path, 'target'], value: '75' }] }, coach.email);
  assert.equal(changed.clients[0].week.exercises[0].target, '75');
  assert.throws(() => updateWorkspace(session, { changes: [{ path: [...path, 'name'], value: 'Otro' }] },
    coach.email), /catálogo/);
  const changes = [
    { path: [...path, 'name'], value: 'Plancha frontal' },
    { path: [...path, 'exerciseId'], value: 'starter-exercise-5-0' }
  ];
  assert.equal(updateWorkspace(session, { changes }, coach.email).clients[0].week.exercises[0].name, 'Plancha frontal');
  exercise.sets[0].reps = '8';
  assert.throws(() => updateWorkspace(session, { changes }, coach.email), /ya tiene registros/);
});

test('la revisión semanal sigue el día configurado y admite una excepción individual', () => {
  const data = { version: 1, ...demoContent() };
  const clients = data.clients.slice(0, 2).map(item => ({ ...item, history: [], week: { ...item.week, number: 1 } }));
  const schedule = { ...data, clients, agenda: [], weeklyReview: { weekday: 0, time: '19:00', anchorDate: '2026-12-07' } };
  const first = reviewAgenda(schedule);
  assert.deepEqual(first.map(item => [item.date, item.time]), [['2026-12-13', '19:00'], ['2026-12-13', '19:00']]);
  const tomorrow = { ...first[0], date: postponeReview('2026-12-07', 1, '2026-12-07') };
  schedule.agenda.push(tomorrow);
  assert.deepEqual(reviewAgenda(schedule).map(item => item.date), ['2026-12-08','2026-12-13']);
  const access = { role: 'client', clientId: clients[0].id };
  assert.deepEqual(view({ data: schedule, access }).data.agenda.map(item => item.date), ['2026-12-08']);
  clients[0].history.push({ archivedAt: '2026-12-13T21:00:00Z' });
  clients[0].week.number++;
  assert.equal(weeklyReview(schedule, clients[0]).date, '2026-12-20');
});
