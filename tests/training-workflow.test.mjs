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
