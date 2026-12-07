import { addBillingDays, billingToday, startMembership, updateMembership } from './membership.js';
import { archiveWeek, approveWeek, createExercise, freshWeek, submitWeek } from './model.js';

const movements = [
  ['Tren inferior', ['Sentadilla con barra', 'Prensa de piernas', 'Zancada atrás', 'Extensión de rodilla', 'Elevación de gemelos', 'Plancha frontal']],
  ['Empuje', ['Press de banca', 'Press inclinado', 'Press militar', 'Elevación lateral', 'Extensión de tríceps', 'Aperturas en polea']],
  ['Cadena posterior', ['Peso muerto rumano', 'Hip thrust', 'Curl femoral', 'Sentadilla búlgara', 'Abducción de cadera', 'Plancha lateral']],
  ['Tracción', ['Jalón al pecho', 'Remo con mancuerna', 'Remo sentado', 'Face pull', 'Curl de bíceps', 'Pallof press']]
];
const technique = [
  { id: 'demo-video-squat', type: 'video', category: 'Piernas y glúteos', title: 'Técnica de sentadilla', link: 'https://www.crossfit.com/essentials/foundational-movement-squat-what-is-a-squat', note: 'Referencia externa de técnica en inglés.' },
  { id: 'demo-video-deadlift', type: 'video', category: 'Piernas y glúteos', title: 'Técnica de peso muerto', link: 'https://www.crossfit.com/essentials/foundational-movement-deadlift', note: 'Referencia externa de técnica en inglés.' }
];

export function templatePlans(exercises) {
  return exercises.map(({ day, name, sets, target, targetReps, restSeconds, restNote, coachNote, videoId, exerciseId, muscleGroup }) => ({
    day, name, setCount: sets.length, target, targetReps, restSeconds, restNote, coachNote, videoId, ...(exerciseId ? { exerciseId, muscleGroup } : {})
  }));
}

export function demoContent() {
  const title = ['Fuerza · 4 días', 'Hipertrofia · 4 días', 'Iniciación · 3 días', 'Adaptación · 2 días'];
  const templates = title.map((name, index) => ({
    id: 'demo-template-' + index, name,
    plans: movements.slice(0, [4, 4, 3, 2][index]).flatMap(([day, list], dayIndex) =>
      list.slice(0, index > 1 ? 4 : 6).map((exercise, position) => ({
        day: 'Día ' + (dayIndex + 1) + ' · ' + day,
        name: exercise, setCount: 3, target: '',
        targetReps: ['5–8', '8–12', '10–12', '10–15'][index], restSeconds: 90,
        coachNote: 'Prioriza la técnica y ajusta la carga a tu nivel.',
        videoId: dayIndex === 0 && position === 0 ? technique[0].id : ''
      }))
    )
  }));
  function log(client, index) {
    client.week.exercises.forEach((exercise, position) => {
      exercise.sets.forEach((set, series) => {
        Object.assign(set, { weight: exercise.target, reps: String(10 - series), rir: String(3 - series), rpe: String(7 + series), done: true });
      });
      if (position === 0) exercise.comment = 'Registro ficticio de técnica y esfuerzo.';
    });
    client.week.wellbeing.notes = 'Seguimiento ficticio de la semana ' + client.week.number + '.';
    client.week.wellbeing.energy = 6 + index % 4;
  }
  const clients = Array.from({ length: 20 }, (_, index) => {
    const number = index + 1;
    const client = {
      id: 'demo-client-' + number, name: 'Cliente de prueba ' + String(number).padStart(2, '0'),
      email: 'cliente' + number + '@example.test', accessEnabled: false,
      goal: ['Ganar fuerza', 'Mejorar composición corporal', 'Recuperar constancia'][index % 3],
      coachNotes: 'Ficha ficticia para probar DLTraining.', nutrition: 'Pautas de ejemplo pendientes de personalizar.',
      history: [], measurements: [], week: freshWeek(1, templates[index % 4].plans.map((plan, exercise) =>
        createExercise({ ...plan, target: String(10 + 5 * ((exercise + index) % 12)) })))
    };
    for (let week = 0; week < 3; week++) {
      log(client, index);
      submitWeek(client);
      approveWeek(client, 'Seguimiento de ejemplo.');
      archiveWeek(client);
      const day = new Date(Date.now() - (3 - week) * 7 * 86400000).toISOString().slice(0, 10);
      client.history[0].archivedAt = day + 'T12:00:00.000Z';
      client.measurements.push({ date: day, weight: 59 + index + week / 4, waist: 71 + index });
    }
    if (index % 3 !== 2) {
      log(client, index);
      submitWeek(client);
      if (index % 3 === 1) approveWeek(client, 'Semana aprobada de ejemplo.');
    }
    return client;
  });
  return { clients, templates, resources: technique, agenda: [] };
}

export function demoMemberships(today = billingToday()) {
  const plans = [
    { id: 'demo-plan-base', name: 'Base · Ejemplo', period: 'month', priceCents: 3900,
      includes: ['Rutina personalizada de 3 días', 'Registro de series y evolución', 'Vídeos de técnica asignados', 'Una revisión mensual'] },
    { id: 'demo-plan-pro', name: 'Seguimiento · Ejemplo', period: 'month', priceCents: 6900,
      includes: ['Rutina personalizada de hasta 4 días', 'Revisión semanal', 'Ajustes de cargas y progresión', 'Una llamada mensual', 'Seguimiento por WhatsApp'] },
    { id: 'demo-plan-team', name: 'Integral · Ejemplo', period: 'quarter', priceCents: 24900,
      includes: ['Plan trimestral de entrenamiento', 'Revisión y ajuste semanal', 'Pautas de nutrición', 'Dos llamadas al mes', 'Seguimiento de mediciones y prioridades'] }
  ];
  const due = { ...startMembership(plans[1], addBillingDays(today, -31)), renewalOn: today };
  return {
    plans,
    assignments: [
      ['demo-client-1', startMembership(plans[0], today)],
      ['demo-client-2', startMembership(plans[2], today)],
      ['demo-client-5', due],
      ['demo-client-3', updateMembership(due, 'grace', today)],
      ['demo-client-4', updateMembership(due, 'unpaid', today)]
    ]
  };
}
