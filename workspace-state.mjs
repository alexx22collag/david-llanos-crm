import { addBillingDays, billingToday, canRequestPlanChange, validBillingDate } from './dist/membership.js';
import { retainedAgenda, reviewForClient, weeklyReview } from './dist/agenda.js';
import { hasSetLog, muscleGroups, planPeriods, rmSettings, starterExercises, weekComplete, sealManualWeek, completedDays, measurementFields, hasMeasurement, seriesRecorded, routineProgress } from './dist/model.js';
import { applyStateChanges } from './dist/state-changes.js';
import { isDeepStrictEqual } from 'node:util';
import { normalizeEmail, randomToken } from './auth.mjs';

export const blankData = { version: 1, clients: [], agenda: [], resources: [] };
const editableSetFields = { weight: [0, 999, 0], reps: [0, 999, 1], rir: [0, 20, 1] };

export function clientProjection(client) {
  const { coachNotes, accessEnabled, googleSubject, ...visible } = client;
  return visible;
}

function validNumber(value, [min, max, step], optional = false) {
  if (optional && value === '') return true;
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value))) return false;
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max && (!step || Number.isInteger(number / step));
}

export function clientChange(current, incoming, now = new Date()) {
  const { week: nextWeek, measurements, name, firstName, lastName, ...nextProfile } = incoming || {};
  const { week: priorWeek, measurements: previousMeasurements, name: currentName,
    firstName: currentFirst, lastName: currentLast, ...profile } = clientProjection(current);
  const invalid = () => { throw Error('Solo puedes editar tu nombre, apellidos, registros y mediciones.'); };
  let identity = {};
  if (name !== currentName || firstName !== currentFirst || lastName !== currentLast) {
    if (typeof firstName !== 'string' || typeof lastName !== 'string' || !firstName.trim() || !lastName.trim() ||
        firstName.length > 80 || lastName.length > 120 || name !== firstName.trim() + ' ' + lastName.trim()) invalid();
    identity = { name, firstName: firstName.trim(), lastName: lastName.trim() };
  }
  if (!isDeepStrictEqual(profile, nextProfile) || !Array.isArray(measurements) ||
      measurements.length > 4_000 || new Set(measurements.map(item => item?.date)).size !== measurements.length) invalid();
  const known = new Set(['date', ...measurementFields.map(field => field.key)]);
  const previousDates = new Set(previousMeasurements.map(item => item.date));
  for (const item of measurements) {
    if (!item || Object.keys(item).some(key => !known.has(key)) ||
        typeof item.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) ||
        !Number.isFinite(Date.parse(item.date)) || new Date(item.date).toISOString().slice(0, 10) !== item.date ||
        (!previousDates.has(item.date) && item.date !== billingToday(now)) ||
        !measurementFields.some(field => hasMeasurement(item[field.key])) ||
        measurementFields.some(({ key, max }) => Object.hasOwn(item, key) && !validNumber(item[key], [0.1, max, 0], true))) invalid();
  }
  if (!nextWeek || typeof nextWeek !== 'object') invalid();
  if (priorWeek.status !== 'active') {
    if (!isDeepStrictEqual(nextWeek, priorWeek)) invalid();
    return { ...current, ...identity, measurements };
  }
  const { status, exercises, wellbeing, submittedAt, submissionMode, ...weekMetadata } = nextWeek;
  const { status: priorStatus, exercises: priorExercises, wellbeing: priorWellbeing, submittedAt: priorSubmittedAt, submissionMode: priorMode, ...priorMetadata } = priorWeek;
  if (!isDeepStrictEqual(weekMetadata, priorMetadata) || !['active', 'submitted'].includes(status) ||
      !Array.isArray(exercises) || exercises.length !== priorExercises.length) invalid();
  if (status === 'active' && (!isDeepStrictEqual(wellbeing, priorWellbeing) || submittedAt !== priorSubmittedAt || submissionMode !== priorMode)) invalid();
  if (status === 'submitted' && (!wellbeing || Object.keys(wellbeing).sort().join(',') !== 'adherence,energy,notes,sleep' ||
      !validNumber(wellbeing.energy, [1, 10, 1]) || !validNumber(wellbeing.sleep, [0, 24, 0.5]) ||
      !validNumber(wellbeing.adherence, [0, 100, 1]) || typeof wellbeing.notes !== 'string' || wellbeing.notes.length > 1500)) invalid();
  const lockedDays = completedDays(priorWeek);
  const savedExercises = exercises.map((exercise, index) => {
    if (!exercise) invalid();
    if (lockedDays.has(priorExercises[index].day) && !isDeepStrictEqual(priorExercises[index], exercise)) {
      throw Error('Este día ya está completado y sus registros son de solo lectura.');
    }
    const { comment, sets, ...details } = exercise;
    const { comment: previousComment, sets: previousSets, ...previousDetails } = priorExercises[index];
    if (!isDeepStrictEqual(details, previousDetails) || typeof comment !== 'string' || comment.length > 600 ||
        !Array.isArray(sets) || sets.length !== previousSets.length) invalid();
    const savedSets = sets.map((set, setIndex) => {
      const previous = previousSets[setIndex];
      if (!set || Object.keys(set).some(key => key !== 'done' && key !== 'rpe' && !Object.hasOwn(editableSetFields, key)) ||
          typeof set.done !== 'boolean' ||
          Object.entries(editableSetFields).some(([field, range]) => !validNumber(set[field], range, true))) invalid();
      const tracked = { weight: set.weight, reps: set.reps, rir: set.rir };
      const changed = Object.keys(tracked).some(key => tracked[key] !== previous[key]);
      return { ...tracked, ...(Object.hasOwn(previous, 'rpe') ? { rpe: previous.rpe } : {}),
        done: changed ? seriesRecorded(tracked) : previous.done };
    });
    return { ...exercise, sets: savedSets };
  });
  const week = { ...priorWeek, status, exercises: savedExercises, wellbeing };
  if (status === 'submitted') {
    if (submissionMode != null && !['manual', 'automatic'].includes(submissionMode)) invalid();
    if (submissionMode === 'automatic' && (!weekComplete(week) || ['energy','sleep','notes'].some(key =>
      !isDeepStrictEqual(wellbeing[key], priorWellbeing[key])))) invalid();
    week.wellbeing = { ...wellbeing, adherence: routineProgress(week).percent };
    week.submittedAt = now.toISOString();
    if (submissionMode) week.submissionMode = submissionMode;
  }
  return { ...current, ...identity, week: status === 'submitted' && submissionMode !== 'automatic' ? sealManualWeek(week) : week, measurements };
}

function assignedResources(data, client) {
  const ids = new Set(client.week.exercises.map(exercise => exercise.videoId).filter(Boolean));
  return data.resources.filter(resource => resource.type === 'video' && ids.has(resource.id));
}

function visibleAgenda(data, client) {
  const recurring = weeklyReview(data, client);
  const agenda = recurring ? [...data.agenda, recurring] : data.agenda;
  return agenda.filter(item => item.clientId === client.id && !item.cancelled && !item.completed)
    .map(({ id, type, clientId, date, time, duration = 30, link = '', reviewWeek, updatedAt }) =>
      ({ id, type, clientId, date, time, duration, link, ...(reviewWeek == null ? {} : { reviewWeek }),
        ...(updatedAt ? { updatedAt } : {}) }));
}

export function view(session) {
  const { data, access, revision } = session;
  const cleanCoach = ({ googleSubject, ...item }) => item;
  const client = data.clients.find(item => item.id === access.clientId);
  const filtered = access.role === 'coach' ? { ...data, clients: data.clients.map(cleanCoach) } :
    { version: data.version, clients: [clientProjection(client)],
      agenda: visibleAgenda(data, client), resources: assignedResources(data, client), templates: [], plans: [],
      planOptions: canRequestPlanChange(client) ? (data.plans || []).filter(plan => plan.id !== client.subscription.id) : [],
      rmSettings: rmSettings(data.rmSettings) };
  return { user: access, data: filtered, revision };
}

export function updateWorkspace(session, incoming, adminEmail, now = new Date()) {
  const { data, access } = session;
  if (incoming && Object.hasOwn(incoming, 'changes')) incoming = applyStateChanges(view(session).data, incoming.changes);
  let next;
  if (!incoming || incoming.version !== 1 || !Array.isArray(incoming.clients)) throw Error('Formato de datos no válido.');
  if (access.role === 'client') {
    const client = data.clients.find(item => item.id === access.clientId);
    if (Object.hasOwn(incoming, 'adminProfile') || incoming.clients.length !== 1 || !isDeepStrictEqual(incoming.resources, assignedResources(data, client)) ||
        (!isDeepStrictEqual(incoming.agenda, visibleAgenda(data, client)) || (incoming.templates && !isDeepStrictEqual(incoming.templates, [])))) throw Error('Solo puedes editar tu ficha.');
    const updated = clientChange(client, incoming.clients[0], now);
    if (Object.hasOwn(incoming, 'planChangeRequest')) {
      const today = billingToday();
      const plan = data.plans?.find(item => item.id === incoming.planChangeRequest);
      if (!plan || plan.id === client.subscription?.id || !canRequestPlanChange(client, today)) {
        throw Error('Solo puedes solicitar otro plan durante los siete días previos o el propio día de renovación.');
      }
      updated.planChange = { id: randomToken(), targetPlan: plan, renewalOn: client.subscription.renewalOn,
        requestedOn: today, reviewOn: addBillingDays(today, 1), status: 'pending' };
    }
    next = { ...data, clients: data.clients.map(item => item.id === access.clientId ? updated : item) };
    if (client.week.status === 'active' && updated.week.status === 'submitted' && !reviewForClient(data.agenda, updated)) {
      const recurring = weeklyReview(data, updated);
      const fallback = { ...data, weeklyReview: { weekday: 0, time: '19:00', anchorDate: billingToday() } };
      const entry = recurring || weeklyReview(fallback, updated);
      if (entry) next.agenda = [...data.agenda, entry];
    }
  } else {
    if (!Array.isArray(incoming.resources) || !Array.isArray(incoming.agenda)) throw Error('Formato de datos no válido.');
    const profile = incoming.adminProfile ?? data.adminProfile;
    let adminProfile;
    if (profile !== undefined) {
      if (typeof profile?.firstName !== 'string' || typeof profile.lastName !== 'string' ||
          !profile.firstName.trim() || !profile.lastName.trim() || profile.firstName.length > 80 || profile.lastName.length > 120) {
        throw Error('Indica un nombre y unos apellidos válidos.');
      }
      adminProfile = { firstName: profile.firstName.trim(), lastName: profile.lastName.trim() };
    }
    const weeklyReview = Object.hasOwn(incoming, 'weeklyReview') ? incoming.weeklyReview : data.weeklyReview;
    if (weeklyReview != null && (!Number.isInteger(weeklyReview.weekday) || weeklyReview.weekday < 0 ||
        weeklyReview.weekday > 6 || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(weeklyReview.time) ||
        typeof weeklyReview.anchorDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(weeklyReview.anchorDate) ||
        !Number.isFinite(Date.parse(weeklyReview.anchorDate)) ||
        new Date(weeklyReview.anchorDate).toISOString().slice(0,10) !== weeklyReview.anchorDate)) throw Error('Horario semanal no válido.');
    const exerciseCatalog = incoming.exerciseCatalog ?? data.exerciseCatalog;
    if (exerciseCatalog !== undefined && (!Array.isArray(exerciseCatalog) || exerciseCatalog.length > 2000 ||
        new Set(exerciseCatalog.map(item => item?.id)).size !== exerciseCatalog.length ||
        exerciseCatalog.some(item => typeof item?.id !== 'string' || typeof item.name !== 'string' ||
          !item.name.trim() || item.name.length > 100 || !muscleGroups.includes(item.group) ||
          typeof item.coachNote !== 'string' || item.coachNote.length > 800 || typeof item.videoId !== 'string'))) {
      throw Error('Hay un ejercicio de catálogo con datos no válidos.');
    }
    const plans = incoming.plans ?? data.plans ?? [];
    if (!Array.isArray(plans) || plans.length > 200 ||
        new Set(plans.map(plan => plan?.id)).size !== plans.length ||
        plans.some(plan => typeof plan?.id !== 'string' || typeof plan.name !== 'string' ||
          !plan.name.trim() || plan.name.length > 100 || !Number.isSafeInteger(plan.priceCents) ||
          plan.priceCents < 0 || plan.priceCents > 99999900 || !Object.hasOwn(planPeriods, plan.period) ||
          !Array.isArray(plan.includes) ||
          plan.includes.some(item => typeof item !== 'string' || !item.trim() || item.length > 240))) {
      throw Error('Hay una tarifa con datos no válidos.');
    }
    const catalog = new Map(plans.map(plan => [plan.id, plan]));
    const exercisesById = new Map((exerciseCatalog ?? starterExercises).map(exercise => [exercise.id, exercise]));
    const previous = new Map(data.clients.map(item => [item.id, item]));
    const decision = incoming.planChangeDecision;
    if (decision !== undefined) {
      const pending = previous.get(decision?.clientId)?.planChange;
      if (!pending || pending.status !== 'pending' || pending.id !== decision.id ||
          !['approved','rejected'].includes(decision.status)) throw Error('La solicitud ya no está pendiente.');
    }
    const emails = new Set();
    const ids = new Set();
    const clients = incoming.clients.map(({ googleSubject, ...item }) => {
      const email = normalizeEmail(item.email);
      if (!email || email === adminEmail || emails.has(email) || ids.has(item.id) ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof item.id !== 'string' ||
          typeof item.name !== 'string' || !item.name.trim() || !Array.isArray(item.week?.exercises) ||
          !Array.isArray(item.history) || !Array.isArray(item.measurements)) throw Error('Hay una ficha con datos o correo no válidos.');
      emails.add(email);
      ids.add(item.id);
      const prior = previous.get(item.id);
      const priorExercises = new Map(prior?.week.exercises.map(exercise => [exercise.id, exercise]));
      for (const exercise of item.week.exercises) {
        const previous = priorExercises.get(exercise.id);
        if (!previous || previous.name === exercise.name) continue;
        const selected = exercisesById.get(exercise.exerciseId);
        if (selected?.name !== exercise.name) throw Error('Selecciona el ejercicio nuevo en el catálogo.');
        if (prior.week.status !== 'active' || previous.legacy || previous.comment || previous.sets.some(hasSetLog)) {
          throw Error('El ejercicio ya tiene registros o la semana está cerrada.');
        }
      }
      const bound = normalizeEmail(prior?.email) === email ? prior.googleSubject : undefined;
      const { subscription: requested, planChange: ignoredPlanChange, ...profile } = item;
      const priorPlan = prior?.subscription;
      let planChange = prior?.planChange;
      if (decision?.clientId === item.id) planChange = { ...planChange, status: decision.status, decidedOn: billingToday() };
      const applying = planChange?.status === 'approved' && requested?.id === planChange.targetPlan.id &&
        priorPlan?.id !== requested?.id && requested.startedOn >= planChange.renewalOn;
      const terms = requested?.id === priorPlan?.id ? priorPlan : applying ? planChange.targetPlan : catalog.get(requested?.id);
      if (applying) planChange = { ...planChange, status: 'applied' };
      else if (['approved', 'pending'].includes(planChange?.status) &&
          (requested?.id !== priorPlan?.id || requested?.renewalOn !== priorPlan?.renewalOn)) {
        planChange = { ...planChange, status: 'superseded' };
      }
      if (requested && !terms) throw Error('Elige un plan válido del catálogo.');
      let subscription = terms;
      if (terms && requested.startedOn !== undefined) {
        const { startedOn, renewalOn, graceUntil, paymentStatus } = requested;
        if (!validBillingDate(startedOn) || !['paid', 'unpaid'].includes(paymentStatus) ||
            (terms.period === 'once' ? renewalOn !== '' : !validBillingDate(renewalOn) || renewalOn <= startedOn) ||
            (graceUntil !== '' && (!validBillingDate(graceUntil) || graceUntil <= renewalOn || paymentStatus === 'unpaid'))) {
          throw Error('Las fechas de la suscripción no son válidas.');
        }
        subscription = { ...terms, startedOn, renewalOn, graceUntil, paymentStatus };
      }
      return { ...profile, ...(subscription ? { subscription } : {}), ...(planChange ? { planChange } : {}), email, accessEnabled: item.accessEnabled === true, ...(bound ? { googleSubject: bound } : {}) };
    });
    next = { version: 1, clients, agenda: incoming.agenda, resources: incoming.resources, templates: Array.isArray(incoming.templates) ? incoming.templates : (data.templates || []), plans, rmSettings: rmSettings(incoming.rmSettings ?? data.rmSettings), ...(exerciseCatalog === undefined ? {} : { exerciseCatalog }), ...(weeklyReview === undefined ? {} : { weeklyReview }), ...(adminProfile === undefined ? {} : { adminProfile }) };
  }
  return { ...next, agenda: retainedAgenda(next.agenda, now) };
}
