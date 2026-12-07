import { accountStore } from '../account-store.mjs';
import { addBillingDays, billingToday, canRequestPlanChange, clientIsActive, membershipStatus, planChangeEvents, startMembership, subscriptionEvents, updateMembership } from '../dist/membership.js';
import { postponeReview, reviewAgenda, weeklyReview } from '../dist/agenda.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { demoContent } from '../dist/demo-content.js';
import { archiveWeek, estimatedRM, finishReview, measurementHistory, routineProgress, submitWeek } from '../dist/model.js';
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
  assert.equal(estimatedRM({ weight: '60', reps: '10', rir: '' }, projection.rmSettings), null);
  assert.equal(estimatedRM({ weight: '60', reps: '8', rir: '2' }, projection.rmSettings), 80);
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

test('la suscripción pasa de vigente a vencida, admite cinco días y puede renovarse', () => {
  const plan = startMembership({ id:'monthly', period:'month' }, '2028-01-31');
  assert.equal(plan.renewalOn, '2028-02-29');
  const person = { accessEnabled: true, subscription: plan };
  assert.equal(clientIsActive(person, '2028-02-28'), true);
  assert.equal(clientIsActive(person, '2028-02-29'), true);
  assert.equal(clientIsActive(person, '2028-03-01'), false);
  const extended = updateMembership(plan, 'grace', '2028-02-29');
  assert.equal(extended.graceUntil, '2028-03-06');
  assert.equal(membershipStatus(extended,'2028-03-05'),'grace');
  assert.equal(membershipStatus(extended,'2028-03-06'),'expired');
  assert.deepEqual(subscriptionEvents([{ ...person, id:'1', subscription:extended }]).map(x => x.date),
    ['2028-02-29','2028-03-06']);
  const unpaid = updateMembership(extended, 'unpaid', '2028-03-02');
  assert.equal(clientIsActive({ ...person, subscription:unpaid }, '2028-03-02'), false);
  assert.equal(updateMembership(plan, 'paid', '2028-02-29').renewalOn, '2028-03-31');
  assert.equal(billingToday(new Date('2029-01-31T23:15:00Z')), '2029-02-01');
});

test('el impago termina las sesiones y pagar recupera el acceso conservando la ficha', () => {
  const adminEmail = 'coach@example.test';
  const store = accountStore(':memory:', adminEmail);
  const coach = store.signIn({ email:adminEmail, subject:'coach' }, 3600);
  let snapshot = store.read(coach);
  const sample = demoContent();
  const client = sample.clients[0];
  const plan = { id:'month', name:'Mensual', priceCents:5000, period:'month', includes:['Rutina'] };
  client.accessEnabled = true;
  client.subscription = startMembership(plan, billingToday());
  assert.equal(store.write(coach, { ...snapshot.data, clients:[client], plans:[plan] }, snapshot.revision).status, 200);
  const session = store.signIn({ email:client.email, subject:'member' }, 3600);
  assert.ok(store.read(session));
  snapshot = store.read(coach);
  snapshot.data.clients[0].subscription = updateMembership(snapshot.data.clients[0].subscription, 'unpaid');
  assert.equal(store.write(coach, snapshot.data, snapshot.revision).status, 200);
  assert.equal(store.read(session), null);
  snapshot = store.read(coach);
  assert.equal(snapshot.data.clients[0].history.length, 3);
  snapshot.data.clients[0].subscription = updateMembership(snapshot.data.clients[0].subscription, 'paid');
  assert.equal(store.write(coach, snapshot.data, snapshot.revision).status, 200);
  assert.equal(store.read(session), null);
  assert.ok(store.signIn({ email:client.email, subject:'member' }, 3600));
  store.close();
});

test('el envío automático exige todas las series y el cierre del entrenador admite una semana parcial', () => {
  const data = { version: 1, ...demoContent() };
  const client = data.clients[2];
  const session = { data, access: { role:'client', clientId:client.id } };
  const incoming = structuredClone(view(session).data);
  const draft = incoming.clients[0];
  submitWeek(draft, 'automatic');
  assert.throws(() => updateWorkspace(session, incoming, 'coach@example.test'), /editar/);
  for (const exercise of draft.week.exercises) for (const set of exercise.sets) Object.assign(set, { weight:'30', reps:'10', rir:'0', done:true });
  const sent = updateWorkspace(session, incoming, 'coach@example.test').clients[2];
  assert.equal(sent.week.status, 'submitted');
  assert.equal(sent.week.submissionMode, 'automatic');

  const choices = new Map(client.week.exercises.map(exercise => [exercise.id, { action:'keep' }]));
  assert.throws(() => finishReview(client, '', choices), /enviada/);
  finishReview(client, 'Seguimiento parcial.', choices, { closeActive: true });
  assert.equal(client.history[0].submissionMode, 'coach');
  assert.equal(client.history[0].exercises[0].sets[0].done, false);
  assert.equal(client.week.status, 'active');
});

test('mandar una semana parcial materializa la cita y distingue las series que quedaron sin hacer', () => {
  const data = { version: 1, ...demoContent() };
  data.weeklyReview = { weekday: 0, time: '19:00', anchorDate: '2032-01-05' };
  const client = data.clients[2];
  const session = { data, access: { role:'client', clientId:client.id } };
  const input = structuredClone(view(session).data);
  const draft = input.clients[0];
  const exercise = draft.week.exercises[0];
  Object.assign(exercise.sets[0], { weight:'37.5', reps:'9', rir:'2', done:true });
  submitWeek(draft);
  const updated = updateWorkspace(session, input, 'coach@example.test');
  const sent = updated.clients[2];
  assert.ok(sent.week.exercises.every(item => item.sets.every(set => set.done)));
  assert.deepEqual(sent.week.skippedAtClose[exercise.id], [1,2]);
  assert.equal(sent.week.exercises[0].sets[0].weight, '37.5');
  assert.equal(sent.week.exercises[0].sets[1].reps, '');
  assert.equal(updated.agenda[0].clientId, client.id);
  assert.equal(updated.agenda[0].time, '19:00');
  const decisions = new Map(sent.week.exercises.map(item => [item.id, { action:'keep' }]));
  finishReview(sent,'Revisada',decisions,{ archive:false });
  assert.equal(sent.week.status,'approved');
  assert.equal(sent.week.number,4);
  archiveWeek(sent);
  assert.equal(sent.history[0].status,'approved');
  assert.equal(sent.week.number,5);
});

test('el entrenador puede guardar su nombre y apellidos sin exponerlos en la sesión del cliente', () => {
  const data = { version: 1, ...demoContent() };
  const coach = { role:'coach', email:'coach@example.test' };
  const next = updateWorkspace({ data, access:coach }, { changes:[
    { path:['adminProfile'], value:{ firstName:' David ', lastName:' Llanos ' } }
  ] }, coach.email);
  assert.deepEqual(view({ data:next, access:coach }).data.adminProfile, { firstName:'David', lastName:'Llanos' });
  const access = { role:'client', clientId:next.clients[0].id };
  assert.equal(view({ data:next, access }).data.adminProfile, undefined);
  assert.throws(() => updateWorkspace({ data:next, access }, {
    changes:[{ path:['adminProfile'], value:{ firstName:'Otro', lastName:'Nombre' } }]
  }, coach.email), /Solo puedes editar/);
});

test('un cliente cambia su nombre y apellidos pero no su correo ni sus permisos', () => {
  const data = { version: 1, ...demoContent() };
  const client = data.clients[2];
  const session = { data, access:{ role:'client', clientId:client.id } };
  const changes = ['firstName','lastName','name'].map((key,index) => ({
    path:['clients',0,key], value:['María','Pérez López','María Pérez López'][index]
  }));
  const changed = updateWorkspace(session,{changes},'coach@example.test').clients[2];
  assert.equal(changed.name,'María Pérez López');
  assert.equal(changed.email,client.email);
  assert.throws(() => updateWorkspace(session,{changes:[...changes,{path:['clients',0,'email'],value:'otro@example.test'}]},
    'coach@example.test'), /Solo puedes editar/);
});

test('completar un día bloquea sus registros sin bloquear los siguientes', () => {
  const data = { version: 1, ...demoContent() };
  const client = data.clients[2];
  const day = client.week.exercises[0].day;
  for (const exercise of client.week.exercises.filter(item => item.day === day)) {
    for (const set of exercise.sets) set.done = true;
  }
  const session = { data, access:{ role:'client', clientId:client.id } };
  const path = index => ['clients',0,'week','exercises',index,'sets',0,'reps'];
  assert.throws(() => updateWorkspace(session,{changes:[{path:path(0),value:'10'}]},'coach@example.test'), /solo lectura/);
  const index = client.week.exercises.findIndex(item => item.day !== day);
  assert.equal(updateWorkspace(session,{changes:[{path:path(index),value:'10'}]},'coach@example.test')
    .clients[2].week.exercises[index].sets[0].reps,'10');
});

test('el cambio de plan se solicita solo en el plazo y se programa una tarea para el día siguiente', () => {
  const data = { version:1, ...demoContent() };
  const existing = { id:'base', name:'Base', period:'month', priceCents:3000, includes:['Rutina'] };
  const nextPlan = { ...existing, id:'other', name:'Otro plan', priceCents:4500 };
  const today = billingToday();
  const client = data.clients[2];
  data.plans = [existing, nextPlan];
  client.subscription = { ...startMembership(existing, addBillingDays(today,-31)), renewalOn:today };
  client.accessEnabled = true;
  const request = { changes:[{ path:['planChangeRequest'], value:nextPlan.id }] };
  const access = { role:'client', clientId:client.id };
  assert.equal(canRequestPlanChange(client,addBillingDays(today,-8)),false);
  assert.equal(canRequestPlanChange(client,addBillingDays(today,-7)),true);
  assert.equal(canRequestPlanChange(client,today),true);
  assert.equal(canRequestPlanChange(client,addBillingDays(today,1)),false);
  const started = updateWorkspace({ data, access },request,'coach@example.test');
  const requested = started.clients[2];
  assert.equal(requested.planChange.status,'pending');
  assert.equal(requested.planChange.targetPlan.priceCents,4500);
  assert.equal(planChangeEvents([requested])[0].date,addBillingDays(today,1));
  assert.throws(() => updateWorkspace({ data:started, access },request,'coach@example.test'), /siete días/);
  const coach = { role:'coach', email:'coach@example.test' };
  const decide = status => ({changes:[{path:['planChangeDecision'],value:{clientId:client.id,id:requested.planChange.id,status}}]});
  const rejected = updateWorkspace({ data:started, access:coach },decide('rejected'),coach.email);
  assert.equal(rejected.clients[2].subscription.id,'base');
  assert.equal(rejected.clients[2].planChange.status,'rejected');
  const approved = updateWorkspace({ data:started, access:coach },decide('approved'),coach.email);
  assert.equal(approved.clients[2].subscription.id,'base');
  assert.equal(approved.clients[2].planChange.status,'approved');
  const paid = structuredClone(approved);
  paid.clients[2].subscription = startMembership(nextPlan,today);
  const applied = updateWorkspace({ data:approved, access:coach },paid,coach.email);
  assert.equal(applied.clients[2].subscription.id,'other');
  assert.equal(applied.clients[2].planChange.status,'applied');
});

test('las medidas corporales son opcionales, se conservan por fecha y no necesitan peso', () => {
  const data = { version:1, ...demoContent() };
  const client = data.clients[2];
  const session = { data, access:{role:'client',clientId:client.id} };
  const input = structuredClone(view(session).data);
  input.clients[0].measurements.push({ date:'2030-01-03', chest:104.5, rightBiceps:31, leftCalf:34 });
  const result = updateWorkspace(session,input,'coach@example.test', new Date('2030-01-03T11:00:00Z')).clients[2];
  assert.deepEqual(result.measurements.at(-1),{date:'2030-01-03',chest:104.5,rightBiceps:31,leftCalf:34});
  assert.equal(measurementHistory(result.measurements,'weight').length,3);
  assert.equal(measurementHistory(result.measurements,'chest').length,1);
  assert.equal(measurementHistory(result.measurements,'back').length,0);
  assert.throws(() => updateWorkspace(session,input,'coach@example.test', new Date('2030-01-04T11:00:00Z')),/mediciones/);
  input.clients[0].measurements.at(-1).date = '2030-01-04';
  input.clients[0].measurements.at(-1).hips = '';
  delete input.clients[0].measurements.at(-1).chest;
  delete input.clients[0].measurements.at(-1).rightBiceps;
  delete input.clients[0].measurements.at(-1).leftCalf;
  assert.throws(() => updateWorkspace(session,input,'coach@example.test', new Date('2030-01-04T11:00:00Z')),/mediciones/);
});

test('peso, repeticiones y RIR marcan la serie y calculan el cumplimiento real', () => {
  const data = { version:1, ...demoContent() };
  const client = data.clients[2];
  const session = { data, access:{role:'client',clientId:client.id} };
  const path = ['clients',0,'week','exercises',0,'sets',0];
  const changes = ['weight','reps','rir'].map((key,index) => ({path:[...path,key],value:['60','10','0'][index]}));
  const result = updateWorkspace(session,{changes},'coach@example.test').clients[2];
  const set = result.week.exercises[0].sets[0];
  assert.equal(set.done,true);
  assert.equal(estimatedRM(set),80);
  const total = client.week.exercises.flatMap(item=>item.sets).length;
  assert.deepEqual(routineProgress(result.week),{done:1,total,percent:Math.round(100/total)});
  const incomplete = updateWorkspace(session,{changes:changes.slice(0,2)},'coach@example.test').clients[2];
  assert.equal(incomplete.week.exercises[0].sets[0].done,false);
  const forged = updateWorkspace(session,{changes:[{path:[...path,'done'],value:true}]},'coach@example.test').clients[2];
  assert.equal(forged.week.exercises[0].sets[0].done,false);
});
