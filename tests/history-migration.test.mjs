import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { retainedAgenda } from '../dist/agenda.js';

test('la migración separa todas las semanas archivadas y conserva la rutina y la última fecha', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const migrate = name => db.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
    migrate('0001_crm.sql');
    const week = { number: 2, archivedAt: '2026-11-30T10:00:00.000Z', note: 'Técnica 💪'.repeat(4_000) };
    const current = { number: 3, exercises: [{ name: 'Press' }] };
    const data = { clients: [{ id: 'a', week: current, history: [week, { number: 1 }] }, { id: 'b', history: [] }], agenda: [] };
    db.exec('DELETE FROM workspace_parts');
    const put = db.prepare('INSERT INTO workspace_parts VALUES (?,?)');
    JSON.stringify(data).match(/[\s\S]{1,24000}/gu).forEach((part, index) => put.run(index, part));
    migrate('0002_training_history.sql');
    const parts = db.prepare('SELECT data FROM workspace_parts ORDER BY part').all();
    const compact = JSON.parse(parts.map(part => part.data).join(''));
    assert.deepEqual(compact.clients[0], { id: 'a', week: current, history: [], lastArchivedAt: week.archivedAt });
    assert.deepEqual(compact.clients[1].history, []);
    assert.deepEqual(db.prepare('SELECT data FROM training_history WHERE client_id=? ORDER BY position').all('a')
      .map(row => JSON.parse(row.data)), data.clients[0].history);
    assert.equal(db.prepare('SELECT revision FROM workspace').get().revision, 1);
  } finally {
    db.close();
  }
});

test('la agenda caduca a los 60 días naturales según la fecha de Madrid', () => {
  const agenda = [
    { date: '2026-10-07' },
    { date: '2026-10-08', completed: true },
    { date: '2026-10-09', cancelled: true },
    { date: '2027-01-02' }
  ];
  assert.deepEqual(retainedAgenda(agenda, new Date('2026-12-06T23:10:00Z')), agenda.slice(2));
});
