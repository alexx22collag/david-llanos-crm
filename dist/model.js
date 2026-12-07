export const measurementFields = [
  { key: 'weight', label: 'Peso', unit: 'kg', max: 999 },
  ...[
    ['waist', 'Cintura'], ['back', 'Espalda'], ['chest', 'Pecho'], ['rightBiceps', 'Bíceps derecho'],
    ['leftBiceps', 'Bíceps izquierdo'], ['rightThigh', 'Muslo derecho'], ['leftThigh', 'Muslo izquierdo'],
    ['hips', 'Cadera'], ['rightCalf', 'Gemelo derecho'], ['leftCalf', 'Gemelo izquierdo']
  ].map(([key,label]) => ({ key, label, unit: 'cm', max: 400 }))
];

export const hasMeasurement = value => value !== '' && value != null && Number.isFinite(Number(value));

export function measurementHistory(measurements, key) {
  return measurements.filter(row => hasMeasurement(row[key])).sort((a,b) => a.date.localeCompare(b.date));
}

export const muscleGroups = ['Pecho', 'Espalda', 'Hombros', 'Brazos', 'Piernas y glúteos', 'Core', 'Movilidad'];
export const starterExercises = [
  ['Pecho', ['Press de banca', 'Press inclinado', 'Aperturas en polea']],
  ['Espalda', ['Jalón al pecho', 'Remo con mancuerna', 'Remo sentado']],
  ['Hombros', ['Press militar', 'Elevación lateral', 'Face pull']],
  ['Brazos', ['Extensión de tríceps', 'Curl de bíceps']],
  ['Piernas y glúteos', ['Sentadilla con barra', 'Prensa de piernas', 'Zancada atrás', 'Extensión de rodilla',
    'Elevación de gemelos', 'Peso muerto rumano', 'Hip thrust', 'Curl femoral', 'Sentadilla búlgara', 'Abducción de cadera']],
  ['Core', ['Plancha frontal', 'Plancha lateral', 'Pallof press']],
  ['Movilidad', ['Rotaciones torácicas', 'Movilidad de tobillo']]
].flatMap(([group, names], groupIndex) => names.map((name, index) => ({
  id: 'starter-exercise-' + groupIndex + '-' + index, name, group, coachNote: '', videoId: ''
})));

export const sections = ['Entrenamiento','Alimentación','Mi evolución','Mediciones','Revisión semanal'];
export const uid = () => globalThis.crypto.randomUUID();
export const maxSets = 30;
const blankSet = () => ({ weight: '', reps: '', rir: '', done: false });
const blankSets = count => Array.from({ length: count }, blankSet);
export const hasSetLog = set => set.done || [set.weight, set.reps, set.rpe, set.rir].some(value => value != null && value !== '');
export const canAssignTemplate = client => client?.week.status === 'active' &&
  !client.week.exercises.some(exercise => exercise.legacy || exercise.comment || exercise.sets.some(hasSetLog));

export function updateExercise(exercise, plan) {
  const count = Number(plan.setCount);
  if (!Number.isInteger(count) || count < 1 || count > maxSets) {
    throw Error('Indica entre 1 y ' + maxSets + ' series.');
  }
  if (exercise.sets.slice(count).some(hasSetLog)) {
    throw Error('Hay registros en las series que quieres quitar. Ajusta el número de series al abrir la próxima semana.');
  }
  const sets = [...exercise.sets.slice(0, count), ...blankSets(Math.max(0, count - exercise.sets.length))];
  const changedExercise = exercise.name && exercise.name.toLowerCase() !== plan.name.toLowerCase();
  if (changedExercise && (exercise.sets.some(hasSetLog) || exercise.legacy || exercise.comment)) {
    throw Error('Este ejercicio ya tiene registros. Añade otro ejercicio o cambia el nombre en la próxima semana.');
  }
  const { setCount, ...details } = plan;
  return { ...exercise, ...details, planId: changedExercise ? uid() : exercise.planId, sets };
}

export function createExercise(plan) {
  const id = uid();
  return updateExercise({ id, planId: id, sets: [], comment: '' }, plan);
}

function migrateExercise(exercise) {
  if (Array.isArray(exercise.sets)) {
    return { ...exercise, sets: exercise.sets.map(set => ({ ...blankSet(), ...set })) };
  }
  const { sets, rest, weight, reps, done, ...details } = exercise;
  const prescription = /^(\d+)\s*[×x]\s*(.+)$/i.exec(sets);
  const count = Math.min(maxSets, Math.max(1, Number(prescription?.[1] || 1)));
  const pause = /^(\d+)\s*(s|seg(?:undos)?|m|min(?:utos)?)?$/i.exec(rest);
  const restSeconds = pause ? Number(pause[1]) * (/^m/i.test(pause[2] || '') ? 60 : 1) : 0;
  return {
    ...details,
    planId: exercise.id,
    sets: blankSets(count),
    targetReps: prescription?.[2] || sets,
    restSeconds: restSeconds <= 3600 ? restSeconds : 0,
    restNote: (!pause || restSeconds > 3600) ? rest : '',
    coachNote: '',
    ...(weight !== '' || reps || done ? { legacy: { weight, reps, done } } : {})
  };
}

export function migrateTraining(data) {
  data.agenda ??= [];
  data.templates ??= [];
  data.plans ??= [];
  data.resources ??= [
    { id: 'example-squat', type: 'video', title: 'Sentadilla: técnica y variantes', note: 'Demostración de CrossFit, en inglés.', link: 'https://www.crossfit.com/essentials/foundational-movement-squat-what-is-a-squat' },
    { id: 'example-deadlift', type: 'video', title: 'Peso muerto convencional', note: 'Demostración de CrossFit, en inglés.', link: 'https://www.crossfit.com/essentials/the-deadlift-crossfit-foundational-movement' },
    { id: 'example-nutrition', type: 'nutrition', title: 'Guía de alimentación saludable', note: 'Material general de la Agencia Española de Seguridad Alimentaria y Nutrición (AESAN).', link: 'https://www.aesan.gob.es/es/nutricion/recomendaciones-dieteticas' }
  ];
  for (const client of data.clients) {
    for (const week of [client.week, ...client.history]) {
      week.exercises = week.exercises.map(migrateExercise);
    }
  }
  return data;
}

export function previousExercise(history, exercise) {
  for (const week of history) {
    const match = week.exercises.find(e => e.planId === exercise.planId)
      || week.exercises.find(e => e.day === exercise.day && e.name === exercise.name);
    if (match && (match.sets.some(hasSetLog) || match.legacy)) return { exercise: match, week: week.number };
  }
}

export function freshWeek(number = 48, exercises = []) {
  return {
    number, status: 'active', feedback: '',
    wellbeing: { energy: 7, sleep: 7, adherence: 0, notes: '' }, exercises
  };
}

function demoWeek() {
  const lower = 'Día 1 · Tren inferior';
  const upper = 'Día 2 · Tren superior';
  const exercises = [
    [lower, 'Sentadilla con barra', 4, '8–10', 120, 60],
    [lower, 'Peso muerto rumano', 3, '10–12', 90, 45],
    [lower, 'Hip thrust', 4, '10', 90, 70],
    [upper, 'Press de banca', 4, '8–10', 120, 35],
    [upper, 'Remo con mancuerna', 3, '12', 60, 18]
  ].map(([day, name, setCount, targetReps, restSeconds, target]) =>
    createExercise({ day, name, setCount, targetReps, restSeconds, target, coachNote: '' })
  );
  return freshWeek(48, exercises);
}
export function seed() {
  const clients = [
    ['Lucía Martínez', 'lucia@example.com', 'Ganar fuerza y mejorar composición corporal'],
    ['Carlos Romero', 'carlos@example.com', 'Volver a entrenar con constancia'],
    ['Ana García', 'ana@example.com', 'Mejorar rendimiento y movilidad']
  ].map(([name, email, goal]) => ({
    id: uid(), name, email, goal, week: demoWeek(), history: [], measurements: [], nutrition: ''
  }));
  const [lucia, carlos, ana] = clients;
  lucia.measurements = [
    { date: '2026-11-11', weight: 64.8, waist: 73 },
    { date: '2026-11-18', weight: 64.3, waist: 72.5 },
    { date: '2026-11-25', weight: 64.1, waist: 72 }
  ];
  lucia.nutrition = 'Prioriza una fuente de proteína en cada comida, verduras variadas y una hidratación regular.';
  for (const [index, set] of carlos.week.exercises[0].sets.entries()) {
    Object.assign(set, { weight: '60', reps: String(10 - index), rir: String(3 - index), done: true });
  }
  carlos.week.wellbeing.notes = 'Completé la primera sesión. Me gustaría revisar la técnica antes de subir la carga.';
  submitWeek(carlos);
  ana.week = freshWeek();

  const agenda = [[lucia, 'call', 0, '17:30'], [carlos, 'review', 1, '10:00'], [ana, 'call', 2, '12:00']].map(
    ([client, type, offset, time]) => {
      const day = new Date();
      day.setDate(day.getDate() + offset);
      const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(value => String(value).padStart(2, '0')).join('-');
      return { id: uid(), clientId: client.id, date, time, type, duration: 30, reminder: 15, link: '', notes: '', example: true };
    }
  );
  return { version: 1, clients, agenda };
}
export function seriesRecorded(set) {
  function numberIn(value, min, max, integer = false) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value))) return false;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max && (!integer || Number.isInteger(number));
  }
  return numberIn(set.weight, 0, 999) && numberIn(set.reps, 1, 999, true) && numberIn(set.rir, 0, 20, true);
}

export function routineProgress(week) {
  let total = 0;
  let done = 0;
  for (const exercise of week.exercises) {
    const skipped = new Set(week.skippedAtClose?.[exercise.id] || []);
    total += exercise.sets.length;
    done += exercise.sets.filter((set, index) => set.done && !skipped.has(index)).length;
  }
  return { done, total, percent: total ? Math.round(done / total * 100) : 0 };
}

export function exercisesComplete(exercises) {
  return exercises.length > 0 && exercises.every(exercise =>
    exercise.sets.length > 0 && exercise.sets.every(set => set.done === true));
}
export function weekComplete(week) {
  return exercisesComplete(week.exercises);
}
export function completedDays(week) {
  const groups = new Map();
  for (const exercise of week.exercises) {
    if (!groups.has(exercise.day)) groups.set(exercise.day, []);
    groups.get(exercise.day).push(exercise);
  }
  return new Set([...groups].filter(([, exercises]) =>
    exercisesComplete(exercises) && exercises.every(exercise => !week.skippedAtClose?.[exercise.id]?.length)
  ).map(([day]) => day));
}

export function sealManualWeek(week) {
  const skippedAtClose = Object.fromEntries(week.exercises.flatMap(exercise => {
    const skipped = exercise.sets.flatMap((set, index) => set.done ? [] : [index]);
    return skipped.length ? [[exercise.id, skipped]] : [];
  }));
  return {
    ...week, skippedAtClose,
    exercises: week.exercises.map(exercise => ({
      ...exercise, sets: exercise.sets.map(set => ({ ...set, done: true }))
    }))
  };
}

export function submitWeek(client, mode = 'manual') {
  if (client.week.status !== 'active') throw Error('Esta semana ya se ha enviado.');
  client.week.status = 'submitted';
  client.week.submittedAt = new Date().toISOString();
  client.week.submissionMode = mode;
  client.week.wellbeing.adherence = routineProgress(client.week).percent;
}
export function returnWeek(client, note) {
  if (client.week.status !== 'submitted') throw Error('Solo puedes devolver una semana enviada.');
  if (!note.trim()) throw Error('Indica qué debe corregir el cliente.');
  for (const exercise of client.week.exercises) {
    for (const index of client.week.skippedAtClose?.[exercise.id] || []) exercise.sets[index].done = false;
  }
  delete client.week.skippedAtClose;
  client.week.status = 'active';
  client.week.revisionNote = note.trim();
}
export function approveWeek(client,feedback){if(client.week.status!=='submitted')throw Error('El cliente debe enviar la revisión primero.');client.week.status='approved';client.week.feedback=feedback.trim();}
export const rmFormulas = { epley: 'Epley', brzycki: 'Brzycki' };
export const planPeriods = { month: 'Mensual', week: 'Semanal', quarter: 'Trimestral', year: 'Anual', once: 'Pago único' };

export function rmSettings(input) {
  const maxReps = Number(input?.maxReps);
  return {
    formula: Object.hasOwn(rmFormulas, input?.formula) ? input.formula : 'epley',
    maxReps: Number.isInteger(maxReps) && maxReps >= 1 && maxReps <= 12 ? maxReps : 12
  };
}

export function estimatedRM(set, input) {
  const { formula, maxReps } = rmSettings(input);
  const kg = Number(set.weight);
  const reps = Number(set.reps);
  if (!seriesRecorded(set)) return null;
  const rir = Number(set.rir);
  const estimatedRepsToFailure = reps + rir;
  if (!(kg > 0) || !Number.isInteger(reps) || reps < 1 ||
      !Number.isInteger(rir) || rir < 0 || estimatedRepsToFailure > maxReps) return null;
  if (estimatedRepsToFailure === 1) return kg;
  const estimate = formula === 'brzycki' ? kg * 36 / (37 - estimatedRepsToFailure) : kg * (1 + estimatedRepsToFailure / 30);
  return Math.round(estimate * 10) / 10;
}

export function finishReview(client, feedback, decisions, { closeActive = false, archive = true } = {}) {
  if (client.week.status !== 'submitted' && !(closeActive && client.week.status === 'active')) throw Error('La semana debe estar enviada.');
  const progression = client.week.exercises.map(exercise => {
    const choice = decisions.get(exercise.id);
    const previous = exercise.target === '' || exercise.target == null ? null : Number(exercise.target);
    if (!choice || !['keep','increase','decrease'].includes(choice.action)) throw Error('Revisa todos los ejercicios.');
    if (choice.action === 'keep') return { id: exercise.id, action: choice.action, target: exercise.target ?? '' };
    const target = Number(choice.target);
    if (choice.target === '' || !Number.isFinite(target) || target < 0 || target > 999 ||
        (previous !== null && (choice.action === 'increase' ? target <= previous : target >= previous))) {
      throw Error('Revisa la nueva carga de ' + exercise.name + '.');
    }
    return { id: exercise.id, action: choice.action, target: String(target) };
  });
  if (client.week.status === 'active') submitWeek(client, 'coach');
  approveWeek(client, feedback);
  client.week.progression = progression;
  if (archive) archiveWeek(client);
}

export function archiveWeek(client) {
  const previous = client.week;
  if (previous.status !== 'approved') throw Error('Aprueba la semana antes de archivarla.');
  client.history.unshift({ ...structuredClone(previous), archivedAt: new Date().toISOString() });
  const exercises = previous.exercises.map(({ legacy, ...exercise }) => ({
    ...exercise, id: uid(), sets: blankSets(exercise.sets.length), comment: '',
    target: previous.progression?.find(choice => choice.id === exercise.id)?.target ?? exercise.target
  }));
  client.week = freshWeek(previous.number + 1, exercises);
}
export function validateBackup(data){if(data?.version!==1||!Array.isArray(data.clients)||!data.clients.length)throw Error('Copia de seguridad no válida.');for(const c of data.clients){if(typeof c.id!=='string'||typeof c.name!=='string'||!Array.isArray(c.week?.exercises)||!Array.isArray(c.history)||!Array.isArray(c.measurements)||!c.week.wellbeing||!['active','submitted','approved'].includes(c.week.status))throw Error('Los datos de clientes están incompletos.');}return data;}
