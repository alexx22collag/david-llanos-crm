import { billingToday, addBillingDays, membershipStatus, startMembership, subscriptionEvents, updateMembership, canRequestPlanChange, planChangeEvents } from './membership.js';
import { stateChanges } from './state-changes.js';
import { demoContent, demoMemberships, templatePlans } from './demo-content.js';
import {
  sections, uid, freshWeek, seed, submitWeek, returnWeek, archiveWeek,
  createExercise, updateExercise, maxSets, migrateTraining, previousExercise, hasSetLog, estimatedRM, finishReview, planPeriods, rmFormulas, rmSettings, muscleGroups, starterExercises, canAssignTemplate, weekComplete, sealManualWeek, completedDays, measurementFields, hasMeasurement, measurementHistory, seriesRecorded, routineProgress
} from './model.js';
import { dateKey, localDate, monthDays, shiftMonth, eventTypes, webLink, eventCalendar, eventMessage, postponeReview, reviewForClient, reviewAgenda, weeklyReview } from './agenda.js';
import { dashboard, clientDirectory, directoryRows, reviewInbox, clientProfile, appointmentStatus } from './coach.js';

const key = 'david-llanos-crm-v1';
const app = document.querySelector('#app');
const modal = document.querySelector('#modal');
const toast = document.querySelector('#toast');
let data;
try { data = migrateTraining(JSON.parse(localStorage.getItem(key)) || seed()); } catch { data = migrateTraining(seed()); }
let role = 'coach';
let clientId = data.clients[0]?.id;
let view = 'home';
let day = '';
let toastTimer;
let restTimer;
let restInterval;
let agendaDate = dateKey(new Date());
let dashboardVisible = false;
let clientQuery = '';
let clientFilter = 'all';
let reviewFilter = 'submitted';
let editingTemplateId = '';
let templateEditMode = false;
let coachCloseWeek = '';
let catalogGroup = '';
let managementOpen = false;
let agendaFilter = 'all';
let authMode = '';
let videoGroup = '';
let metricKey = '';
let measurementLimit = 12;
let session = null;
let revision = 0;
let pendingSave = Promise.resolve();
let stateWrites = 0;
let liveRefresh = false;
let liveAgenda;
let noticesOpen = false;
const dirtyForms = new WeakSet();
const unsavedSeries = new Map();
let previousTraining;
let emailLoginEnabled = false;
let googleLoginEnabled = true;
let emailLoginToken = '';
const client = () => data.clients.find(c => c.id === clientId);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number = value => Number(value).toLocaleString('es-ES');
const date = value => new Intl.DateTimeFormat('es-ES', {dateStyle:'medium'}).format(new Date(value.length === 10 ? value + 'T12:00:00' : value));
const initials = name => name.trim().split(/\s+/).slice(0,2).map(word => word[0].toUpperCase()).join('');
const btn = (label, action, variant = '', value = '') => '<button type="button" class="btn '+variant+'" data-action="'+action+'" data-value="'+esc(value)+'">'+label+'</button>';
const badge = week => '<span class="badge '+({active:'gray',submitted:'',approved:'green'}[week.status])+'">'+
  (week.status === 'active' && week.revisionNote ? 'Por corregir' : {active:'En curso',submitted:'Por revisar',approved:'Aprobada'}[week.status])+'</span>';
const empty = label => '<p class="empty">'+label+'</p>';
const resourceTypes = { video: 'Vídeo de técnica', nutrition: 'Alimentación' };
const longDate = key => new Intl.DateTimeFormat('es-ES', { dateStyle: 'full' }).format(localDate(key));
const monthName = key => new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric' }).format(localDate(key));
const external = (label, url, classes = 'btn') => url
  ? '<a class="' + classes + '" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>'
  : '';
function notify(message) {
  toast.textContent = message;
  toast.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.style.display = 'none'; }, 3300);
}
function stopRest() {
  clearInterval(restInterval);
  restTimer = undefined;
}
function updateRest() {
  const remaining = restTimer ? Math.ceil((restTimer.end - Date.now()) / 1000) : 0;
  if (restTimer && remaining <= 0) {
    stopRest();
    notify('Descanso terminado');
  }
  for (const button of app.querySelectorAll('[data-action="rest"]')) {
    const running = restTimer?.exerciseId === button.dataset.value;
    button.textContent = running
      ? 'Detener descanso · ' + Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0')
      : 'Iniciar descanso';
    if (running) button.setAttribute('aria-label', 'Detener descanso');
    else button.removeAttribute('aria-label');
  }
}
function toggleRest(exercise) {
  const wasRunning = restTimer?.exerciseId === exercise.id;
  stopRest();
  if (!wasRunning) {
    restTimer = { exerciseId: exercise.id, end: Date.now() + exercise.restSeconds * 1000 };
    restInterval = setInterval(updateRest, 250);
  }
  updateRest();
}
async function persist(change, selectedId, retry = false) {
  stateWrites++;
  const next = structuredClone(data);
  try {
    change(next, next.clients.find(c => c.id === selectedId));
    if (['google', 'cloudflare'].includes(authMode)) {
      const changes = authMode === 'cloudflare' ? stateChanges(data, next) : null;
      if (changes && !changes.length) return true;
      const response = await fetch('/api/state', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes ? { changes, revision } : { data: next, revision }), signal: AbortSignal.timeout(12_000)
      });
      const result = await response.json();
      if (response.status === 409 && retry) {
        const refresh = await fetch('/api/session', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
        const current = await refresh.json();
        if (refresh.ok && current.user?.email === session?.email && current.data) {
          data = current.data;
          revision = current.revision;
          return persist(change, selectedId);
        }
      }
      if (!response.ok) throw Error(result.error);
      data = result.data;
      liveAgenda = undefined;
      revision = result.revision;
    } else {
      localStorage.setItem(key, JSON.stringify(next));
      data = next;
    }
    return true;
  } catch (error) {
    notify(error.name === 'QuotaExceededError' ? 'No queda espacio para guardar en este dispositivo.' : error.message);
    return false;
  } finally {
    stateWrites--;
  }
}
function commit(change, { retry = false } = {}) {
  const selectedId = clientId;
  const save = pendingSave.then(() => persist(change, selectedId, retry));
  pendingSave = save.catch(() => {});
  return save;
}
function navigate(to) {
  coachCloseWeek = '';
  if (managementPages.includes(to)) managementOpen = true;
  if (to === 'templates') { editingTemplateId = ''; templateEditMode = false; }
  view = to;
  day = '';
  render();
  window.scrollTo(0,0);
  app.querySelector('h1')?.focus({preventScroll:true});
}
function head(kicker, title, text, actions = '') {
  return '<div class="intro"><div><div class="eyebrow">'+kicker+'</div><h1 tabindex="-1">'+title+'</h1><p>'+text+'</p></div>'+(actions ? '<div class="actions">'+actions+'</div>' : '')+'</div>';
}
const brandLockup = '<img class="brand-lockup" src="./david-llanos-lockup.jpg" alt="David Llanos Coaching" width="1040" height="484">';
const stat = (label, value, hint) => '<div class="stat"><div class="label">'+label+'</div><div class="value">'+value+'</div><div class="hint">'+hint+'</div></div>';
function agendaPage() {
  return head('Calendario del entrenador', 'Agenda', 'Programa llamadas y revisiones para tus clientes.', btn('Horario semanal de revisión','weekly-review') + btn('+ Nueva cita', 'new-event', 'primary')) +
    '<div class="agenda-toolbar"><label>Mostrar <select id="agenda-filter">' +
    [['all', 'Todas las citas'], ['call', 'Llamadas'], ['review', 'Revisiones'], ['subscription','Suscripciones'], ['plan-change','Cambios de plan']].map(([value, label]) =>
      '<option value="' + value + '"' + (agendaFilter === value ? ' selected' : '') + '>' + label + '</option>').join('') +
    '</select></label></div>' + calendarPanel();
}
function calendarPanel() {
  const month = agendaDate.slice(0, 7);
  const today = dateKey(new Date());
  const entries = coachAgenda(data).filter(item => agendaFilter === 'all' || item.type === agendaFilter)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const onDay = entries.filter(entry => entry.date === agendaDate);
  const upcoming = entries.filter(entry => !entry.cancelled && !entry.completed && entry.date > agendaDate).slice(0, 4);
  const dayCells = monthDays(month).map(key => {
    const count = entries.filter(entry => !entry.cancelled && entry.date === key).length;
    const label = longDate(key) + (count ? ', ' + count + (count === 1 ? ' cita' : ' citas') : '');
    const classes = ['calendar-day', key.slice(0, 7) !== month && 'outside', key === today && 'today'].filter(Boolean).join(' ');
    return '<button type="button" class="' + classes + '" data-action="agenda-day" data-value="' + key +
      '" aria-pressed="' + (key === agendaDate) + '"' + (key === today ? ' aria-current="date"' : '') +
      ' aria-label="' + esc(label) + '">' + Number(key.slice(-2)) +
      (count ? '<span aria-hidden="true" class="day-count">' + count + '</span>' : '') + '</button>';
  }).join('');
  const weekdayLabels = [
    ['Lun', 'Lunes'], ['Mar', 'Martes'], ['Mié', 'Miércoles'], ['Jue', 'Jueves'],
    ['Vie', 'Viernes'], ['Sáb', 'Sábado'], ['Dom', 'Domingo']
  ].map(([short, full]) => '<span aria-label="' + full + '">' + short + '</span>').join('');
  return '<div class="grid agenda-grid"><section class="card glass-panel calendar-card" aria-label="Calendario">' +
    '<div class="card-head"><h2 class="calendar-month">' + monthName(agendaDate) + '</h2><div class="actions">' +
    '<button type="button" class="btn calendar-arrow" data-action="agenda-month" data-value="-1" aria-label="Mes anterior">' +
    '<span aria-hidden="true">&lsaquo;</span></button>' + btn('Hoy', 'agenda-today') +
    '<button type="button" class="btn calendar-arrow" data-action="agenda-month" data-value="1" aria-label="Mes siguiente">' +
    '<span aria-hidden="true">&rsaquo;</span></button></div></div>' +
    '<div class="calendar-weekdays">' + weekdayLabels + '</div><div class="calendar-days">' + dayCells + '</div></section>' +
    '<section class="card glass-panel agenda-date-card"><div class="card-head agenda-day-header">' +
    '<span class="agenda-date-number" aria-hidden="true">' + Number(agendaDate.slice(-2)) + '</span>' +
    '<div><div class="agenda-day-caption">Agenda del día</div><h2 class="agenda-heading">' + longDate(agendaDate) + '</h2></div></div>' +
    (onDay.map(entry => eventListItem(entry)).join('') || '<div class="agenda-empty"><strong>Sin citas este día</strong>' +
      '<p>Puedes añadir una llamada o revisión.</p>' + btn('Programar cita', 'new-event') + '</div>') +
    (upcoming.length ? '<h3 class="upcoming-title">Próximas citas</h3>' + upcoming.map(entry => eventListItem(entry, true)).join('') : '') +
    '</section></div>';
}

function coachAgenda(workspace) {
  return [...reviewAgenda(workspace), ...subscriptionEvents(workspace.clients), ...planChangeEvents(workspace.clients)];
}
function subscriptionLabel(entry) {
  return entry.unpaid ? 'Suscripción sin pagar' : entry.grace ? 'Fin del plazo de pago' : 'Revisar suscripción';
}
function eventListItem(entry, showDate = false) {
  const assigned = data.clients.find(c => c.id === entry.clientId);
  const title = (entry.type === 'subscription' ? subscriptionLabel(entry) : entry.type === 'plan-change' ? 'Revisar cambio de plan' : eventTypes[entry.type]) + ' · ' + (assigned?.name || 'Cliente');
  return '<button class="agenda-entry' + (entry.completed ? ' completed' : '') + '" data-action="show-event" data-value="' + esc(entry.id) + '">' +
    '<span class="agenda-time">' + (showDate ? date(entry.date) + (entry.time ? ' · ' : '') : '') + esc(entry.time) + '</span>' +
    '<strong>' + esc(title) + '</strong>' +
    (entry.cancelled || entry.completed || entry.example ? '<span class="footer-note">' +
      [entry.cancelled || entry.completed ? appointmentStatus(entry) : '', entry.example ? 'Ejemplo' : ''].filter(Boolean).join(' · ') + '</span>' : '') + '</button>';
}
const field = (name, label, attrs = '', value = '') => '<label>'+label+'<input name="'+name+'" '+attrs+' value="'+esc(value)+'"></label>';
const area = (name,label,value = '', attrs = '') => '<label class="full">'+label+'<textarea name="'+name+'" '+attrs+'>'+esc(value)+'</textarea></label>';
function selectField(name, label, options, selected = '') {
  return '<label>' + label + '<select name="' + name + '">' + options.map(([value, title]) =>
    '<option value="' + esc(value) + '"' + (String(value) === String(selected) ? ' selected' : '') + '>' + esc(title) + '</option>'
  ).join('') + '</select></label>';
}
function weeklyProgress(week) {
  const { done, total, percent } = routineProgress(week);
  return { text: done + ' de ' + total + ' series hechas', percent };
}

function legacyLog(log) {
  if (!log) return '';
  const details = [
    log.weight !== '' && number(log.weight) + ' kg',
    log.reps && esc(log.reps) + ' rep.',
    log.done && 'Marcado como hecho'
  ].filter(Boolean);
  return '<p class="footer-note record"><strong>Resumen del registro anterior</strong><br>' + details.join(' · ') + '</p>';
}

const setFields = [
  { name: 'weight', heading: 'Peso (kg)', label: 'Peso en kg', min: 0, max: 999, step: 'any', mode: 'decimal' },
  { name: 'reps', heading: 'Reps', label: 'Repeticiones', min: 0, max: 999, step: 1, mode: 'numeric' },
  { name: 'rir', heading: 'RIR', label: 'RIR', min: 0, max: 20, step: 1, mode: 'numeric' }
];

function seriesReference(prior, n) {
  const reference = prior && hasSetLog(prior) ? [
    prior.weight !== '' && number(prior.weight) + ' kg',
    prior.reps !== '' && number(prior.reps) + ' rep.',
    prior.rir !== '' && 'RIR ' + number(prior.rir)
  ].filter(Boolean).join(' · ') : '';
  return reference ? '<tr class="set-reference" role="row"><td colspan="6" role="cell">Anterior, serie ' + n + ': ' + reference + '</td></tr>' : '';
}

function setTable(e, editable, previous) {
  const columns = '<th scope="col" role="columnheader">Serie</th>' +
    setFields.map(({ heading, label }) => '<th scope="col" role="columnheader" aria-label="' + label + '">' + heading + '</th>').join('') +
    '<th scope="col" role="columnheader">1RM est.</th><th scope="col" role="columnheader">Hecha</th>';
  const rows = e.sets.map((set, index) => {
    const n = index + 1;
    const attrs = ' data-exercise="' + esc(e.id) + '" data-set="' + index + '"';
    const rowHeader = '<th scope="row" role="rowheader"><span class="set-cell-label" aria-hidden="true">Serie </span>' + n + '</th>';
    const cell = (heading, value) => '<td role="cell"><span class="set-cell-label" aria-hidden="true">' + heading + '</span>' + value + '</td>';
    const values = setFields.map(({ name, heading, label, min, max, step, mode }) => {
      const displayed = editable && name === 'weight' && set.weight === '' ? (e.target ?? '') : set[name];
      const value = editable
        ? '<input type="number" min="' + min + '" max="' + max + '" step="' + step + '" inputmode="' + mode +
          '" aria-label="' + label + ', serie ' + n + ' de ' + esc(e.name) + '" value="' + esc(displayed) + '"' + attrs + ' data-field="' + name + '">'
        : (set[name] === '' ? '—' : number(set[name]));
      return cell(heading, value);
    }).join('');
    const skipped = e.skippedAtClose?.includes(index);
    const marker = skipped ? 'Sin completar' : set.done ? 'Sí' : '—';
    const done = '<span data-set-done' + (set.done && !skipped ? ' class="set-done"' : '') + '>' + marker + '</span>';
    const rm = estimatedRM(set, data.rmSettings);
    return '<tr class="set-row" role="row">' + rowHeader + values + cell('1RM est.', '<span data-estimated-rm>' + (rm == null ? '—' : number(rm) + ' kg') + '</span>') + cell('Hecha', done) + '</tr>' +
      seriesReference(previous?.sets[index], n);
  }).join('');
  return '<table class="sets-table" role="table" aria-label="Series de ' + esc(e.name) +
    '"><thead role="rowgroup"><tr role="row">' + columns + '</tr></thead><tbody role="rowgroup">' + rows + '</tbody></table>';
}

const exerciseExpansion = new Map();
const exerciseComplete = exercise => exercise.sets.length > 0 && exercise.sets.every(seriesRecorded);
const exerciseKey = (client, exercise) => JSON.stringify([client.id, client.week.number, exercise.id]);

function setExerciseExpanded(button, expanded) {
  delete button.dataset.foldWhenDone;
  exerciseExpansion.set(button.dataset.key, expanded);
  button.setAttribute('aria-expanded', expanded);
  button.closest('.exercise').classList.toggle('exercise-collapsed', !expanded);
}

function exercise(e, editable = false, coachEdit = false, previous, showVideo = role === 'coach', foldKey) {
  const prescription = [e.sets.length + ' × ' + esc(e.targetReps),
    e.target !== '' && 'Objetivo ' + number(e.target) + ' kg',
    e.restSeconds ? 'Descanso ' + e.restSeconds + ' s' : esc(e.restNote)
  ].filter(Boolean).join(' · ');
  const showTable = editable || e.sets.some(hasSetLog);
  const prior = previous?.exercise;
  const video = showVideo && data.resources.find(resource => resource.id === e.videoId && resource.type === 'video');
  const complete = exerciseComplete(e);
  const expanded = !foldKey || (exerciseExpansion.get(foldKey) ?? !complete);
  const bodyId = 'exercise-body-' + encodeURIComponent(e.id);
  return '<article class="exercise' + (expanded ? '' : ' exercise-collapsed') + '"><div class="exercise-title"><div><h3>' + esc(e.name) + '</h3>' +
    '<div class="prescription">' + prescription + '</div></div>' + (coachEdit ? btn('Editar', 'edit-exercise', '', e.id) : '') + '</div>' +
    (foldKey ? '<button type="button" class="exercise-toggle" data-action="toggle-exercise" data-key="' + esc(foldKey) +
      '" aria-controls="' + bodyId + '" aria-expanded="' + expanded + '"><span><strong>' + esc(e.name) + '</strong>' +
      '<span class="prescription">' + prescription + '</span></span><span class="exercise-toggle-status">' +
      '<span data-exercise-complete' + (complete ? '' : ' hidden') + '>✓ Completo</span><span class="exercise-chevron" aria-hidden="true"></span></span></button>' : '') +
    '<div class="exercise-body"' + (foldKey ? ' id="' + bodyId + '"' : '') + '>' +
    (e.coachNote ? '<p class="coach-note"><strong>Indicación del entrenador</strong><br>' + esc(e.coachNote) + '</p>' : '') +
    (video || (editable && e.restSeconds) ? '<div class="rest-control actions">' +
      (editable && e.restSeconds ? btn('Iniciar descanso', 'rest', '', e.id) : '') +
      (video ? external('Ver técnica', video.link) : '') + '</div>' : '') +
    (prior ? priorTitle(previous) : editable && authMode === 'cloudflare' ? '<div data-prior-exercise="' + esc(e.id) + '"></div>' : '') +
    (showTable ? setTable(e, editable, prior) : '<p class="footer-note record">Sin registros por serie.</p>') +
    (e.nextLoadLabel ? '<p class="coach-note">' + esc(e.nextLoadLabel) + '</p>' : '') + legacyLog(e.legacy) + legacyLog(prior?.legacy) +
    (editable ? '<div class="exercise-comment">' + field('comment', 'Comentario del ejercicio',
      'maxlength="600" placeholder="¿Cómo te fue?" data-exercise="' + esc(e.id) + '" data-field="comment"', e.comment) + '</div>'
      : (e.comment ? '<p class="record"><strong>Comentario del cliente</strong><br>' + esc(e.comment) + '</p>' : '')) + '</div></article>';
}

function workoutLog(week) {
  const days = [...new Set(week.exercises.map(e => e.day))];
  return days.map(day => '<div class="log-day"><h3>' + esc(day) + '</h3>' +
    week.exercises.filter(e => e.day === day).map(e => {
      const decision = week.progression?.find(item => item.id === e.id);
      const logged = { ...e, skippedAtClose: week.skippedAtClose?.[e.id] };
      if (!decision) return exercise(logged);
      const label = { keep: 'Mantener', increase: 'Subir peso', decrease: 'Bajar peso' }[decision.action];
      return exercise({ ...logged, nextLoadLabel: label + (decision.target !== '' ? ' · ' + number(decision.target) + ' kg' : '') });
    }).join('') + '</div>').join('');
}
function training(c) {
  const w = c.week;
  const days = [...new Set(w.exercises.map(e => e.day))];
  const selected = days.includes(day) ? day : days[0];
  const editable = role === 'client' && w.status === 'active';
  const coachEdit = role === 'coach' && w.status === 'active';
  const completed = role === 'client' ? completedDays(w) : new Set();
  const dayEditable = editable && !completed.has(selected);
  const { text, percent } = weeklyProgress(w);
  return '<div class="grid training-layout"><div class="training-main"><section class="card"><div class="card-head"><h2>Rutina asignada</h2>'+badge(w)+'</div>'+
    (editable && days.length ? '<p data-save-status role="status" class="footer-note">' + (unsavedSeries.size ? 'Registros pendientes.' : '') + '</p>' + '<div data-retry-series ' + (unsavedSeries.size ? '' : 'hidden') + '>' + btn('Reintentar registros pendientes','retry-series') + '</div>' + '<details class="training-help"><summary>Cómo registrar una serie</summary><p class="footer-note">Introduce peso, repeticiones y RIR (repeticiones que te quedaban). Al completar los tres, la serie se marca como hecha y se estima tu 1RM.</p></details>' : '')+
    (days.length ? '<div class="day-tabs" aria-label="Días de entrenamiento">'+days.map(d => '<button data-action="day" data-value="'+esc(d)+'" aria-pressed="'+(d===selected)+'" class="'+
      [d === selected ? 'active' : '', completed.has(d) ? 'day-completed' : ''].filter(Boolean).join(' ')+'">'+esc(d)+
      (completed.has(d) ? ' <span aria-label="completado">✓</span>' : '')+'</button>').join('')+'</div><div>'+
      w.exercises.filter(e => e.day === selected).map(e => exercise({ ...e, skippedAtClose: w.skippedAtClose?.[e.id] }, dayEditable, coachEdit, dayEditable && authMode !== 'cloudflare' ? previousExercise(c.history, e) : undefined, true, role === 'client' ? exerciseKey(c, e) : undefined)).join('')+'</div>' : empty('Aún no hay ejercicios asignados.'))+'</section></div>'+
    '<aside class="training-aside"><div class="week-banner"><div class="training-progress-heading"><h2>Semana '+w.number+'</h2><span data-progress-percent>'+percent+'%</span></div><p data-series-progress>'+text+'</p><div class="progress" role="progressbar" aria-label="Series completadas" aria-valuenow="'+percent+'"><span style="width:'+percent+'%"></span></div></div>'+
    '<section class="card"><h2>Objetivo</h2><p class="muted">'+esc(c.goal || 'Pendiente de definir')+'</p>'+btn(editable ? 'Mandar a revisar' : 'Ver revisión','view','',4)+'</section></aside></div>';
}
function reviewDecisions(week) {
  const days = [...new Set(week.exercises.map(item => item.day))];
  return '<form data-form="approve"><p class="muted">Consulta cada día y decide qué carga pautar en la semana siguiente.</p>' +
    days.map((label, index) => '<details class="review-day"' + (index === 0 ? ' open' : '') + '><summary>' + esc(label) + '</summary>' +
      week.exercises.filter(item => item.day === label).map(item => {
        const name = 'decision-' + esc(item.id);
        const target = item.target ?? '';
        return exercise({ ...item, skippedAtClose: week.skippedAtClose?.[item.id] }) + '<fieldset class="load-review"><legend>Carga siguiente · ' + esc(item.name) + '</legend>' +
          [['keep','Mantener'],['increase','Subir peso'],['decrease','Bajar peso']].map(([value,label]) =>
            '<label><input type="radio" name="' + name + '" value="' + value + '"' + (value === 'keep' ? ' checked' : '') + '> ' + label + '</label>').join('') +
          '<div data-next-load hidden>' +
          field('target-' + item.id, 'Nueva carga (kg)', 'type="number" min="0" max="999" step="any" inputmode="decimal" disabled', target) + '</div>' +
          '</fieldset>';
      }).join('') + '</details>').join('') +
    area('feedback','Comentario del entrenador','','maxlength="1500"') +
    '<div class="modal-actions">' + (week.status === 'submitted' ? btn('Pedir corrección','return-week') : '') +
    '<button class="btn primary">Guardar revisión</button></div></form>';
}

function reviewSchedule(client) {
  const item = reviewForClient(data.agenda, client) || weeklyReview(data, client);
  return '<section class="card"><h2>Fecha de revisión</h2>' +
    (item ? '<p>' + longDate(item.date) + ' · ' + esc(item.time) + '</p>' :
      '<p class="muted">Todavía sin fecha.</p>') +
    (role === 'coach' ? '<div class="actions">' +
      btn(item ? 'Cambiar fecha' : 'Programar revisión','schedule-reviews','',client.id) +
      btn('Revisar mañana','review-tomorrow','',client.id) +
      (item && client.week.status === 'active' ? postponeButtons(item.id) : '') + '</div>' : '') + '</section>';
}
function postponeButtons(id) {
  return btn('Aplazar 1 día','postpone-review','',id + ':1') + btn('Aplazar 2 días','postpone-review','',id + ':2');
}

const reviewClock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function canCoachClose(workspace, client) {
  const appointment = reviewForClient(workspace.agenda, client) || weeklyReview(workspace, client);
  return client.week.status === 'active' && (!appointment ||
    appointment.date + 'T' + appointment.time <= reviewClock.format(new Date()).replace(' ', 'T'));
}

function review(c) {
  const w = c.week;
  const canClose = role === 'coach' && canCoachClose(data, c);
  const forced = canClose && coachCloseWeek === c.id + ':' + w.number;
  const editable = role === 'client' && w.status === 'active';
  return '<div class="grid"><div><section class="card"><div class="card-head"><h2>Semana '+w.number+'</h2>'+badge(w)+'</div>'+
    (w.status === 'active' && w.revisionNote ? '<p class="coach-note"><strong>Corrección solicitada</strong><br>'+esc(w.revisionNote)+'</p>' : '')+
    (editable ? '<form data-form="submit" class="form-grid">'+
      field('energy','Energía (1–10)','required type="number" min="1" max="10"',w.wellbeing.energy)+
      field('sleep','Horas de sueño por noche','required type="number" min="0" max="24" step="0.5"',w.wellbeing.sleep)+
      adherenceSummary(w) +
      area('notes','Notas de la semana',w.wellbeing.notes,'maxlength="1500"')+
      '<div class="full"><p class="footer-note">Esto cierra la rutina y la manda a la agenda de revisión. David verá qué series quedaron sin completar.</p><button class="btn primary">Mandar a revisar</button></div></form>' :
      readReview(w) +
      (canClose && !forced ? '<div class="actions">' + btn('Revisar con lo registrado','coach-close-week','primary') + '</div>' : '') +
      (role === 'coach' && w.status === 'approved' ? '<div class="actions">'+btn('Archivar y abrir nueva semana','archive','primary')+'</div>' : ''))+'</section>'+
    '<section class="card"><h2>Registro de entrenamiento</h2><p class="muted">'+weeklyProgress(w).text+'</p>'+
    (role === 'coach' && (w.status === 'submitted' || forced) ? reviewDecisions(w) : (workoutLog(w) || empty('Semana sin ejercicios.')))+'</section></div>'+
    '<aside>' + reviewSchedule(c) + '<section class="card"><h2>Historial</h2>' + btn('Ver historial', 'open-history', '', c.id) + '</section></aside></div>';
}
function adherenceSummary(week) {
  const { done, total, percent } = routineProgress(week);
  return '<p class="full record"><strong>Cumplimiento de la rutina · ' + percent + ' %</strong><br>' +
    done + ' de ' + total + ' series completadas</p>';
}
function readReview(w) {
  const {energy,sleep,notes} = w.wellbeing;
  const source = w.submissionMode === 'automatic' ? 'Semana enviada automáticamente al completar las series.' :
    w.submissionMode === 'coach' ? 'Semana cerrada por el entrenador con los registros disponibles.' : '';
  return (source ? '<p class="muted">' + source + '</p>' : '<div class="metric-list"><div class="metric"><span>Energía</span><strong>'+number(energy)+'/10</strong></div><div class="metric"><span>Sueño</span><strong>'+number(sleep)+' h</strong></div></div>'+
    '<p class="record"><strong>Notas del cliente</strong><br>'+esc(notes || 'Sin notas')+'</p>') + adherenceSummary(w) +
    (w.status === 'approved' ? '<p class="record"><strong>Comentario del entrenador</strong><br>'+esc(w.feedback || 'Sin comentario')+'</p>' : '');
}
function nutrition(c) {
  return '<section class="card"><div class="card-head"><h2>Pautas del entrenador</h2>'+(role === 'coach' ? btn('Ver recursos de alimentación','view','','resources') : '')+'</div>'+
    (role === 'coach' ? '<form data-form="nutrition">'+area('nutrition','Plan de alimentación',c.nutrition,'maxlength="4000"')+'<div class="modal-actions"><button class="btn primary">Guardar pautas</button></div></form>' : '<p class="record">'+esc(c.nutrition || 'El entrenador aún no ha añadido pautas.')+'</p>')+'</section>';
}
function measurements(c) {
  const rows = [...c.measurements].sort((a,b) => b.date.localeCompare(a.date));
  return '<section class="card"><h2>Últimas mediciones</h2><div class="measurement-grid">' +
    measurementFields.map(({ key, label, unit }) => {
      const latest = rows.find(row => hasMeasurement(row[key]));
      return '<div class="measurement-item"><span>' + esc(label) + '</span><strong>' +
        (latest ? number(latest[key]) + ' ' + unit : 'Sin registros') + '</strong>' +
        (latest ? '<small class="muted">' + date(latest.date) + '</small>' : '') + '</div>';
    }).join('') + '</div></section><section class="card"><div class="card-head"><h2>Historial de mediciones</h2>' +
    btn('Ver progreso','view','',2) + '</div>' +
    (rows.slice(0,measurementLimit).map((row, index) => {
      const count = measurementFields.filter(({key}) => hasMeasurement(row[key])).length;
      return '<details class="measurement-entry"' + (index === 0 ? ' open' : '') + '><summary>' + date(row.date) +
        ' <span class="muted">· ' + count + (count === 1 ? ' medida' : ' medidas') + '</span></summary>' +
        '<dl class="measurement-entry-values">' + measurementFields.filter(({key}) => hasMeasurement(row[key]))
          .map(({key,label,unit}) => '<div><dt>' + esc(label) + '</dt><dd>' + number(row[key]) + ' ' + unit + '</dd></div>').join('') +
        '</dl>' + (role === 'client' ? btn('Editar registro','measure','',row.date) : '') + '</details>';
    }).join('') || empty('Todavía no hay mediciones.')) +
    (rows.length > measurementLimit ? btn('Ver más fechas','more-measurements') : '') + '</section>';
}
function evolution(c) {
  const metric = measurementFields.find(item => item.key === metricKey) ||
    measurementFields.find(({key}) => c.measurements.some(row => hasMeasurement(row[key]))) || measurementFields[0];
  const records = measurementHistory(c.measurements, metric.key);
  const selector = '<details class="metric-picker"><summary aria-label="Medida: ' + esc(metric.label) +
    '">' + esc(metric.label) + ' <span aria-hidden="true">⌄</span></summary><div class="metric-picker-options">' +
    measurementFields.map(item => btn(esc(item.label),'choose-measurement-metric',item.key === metric.key ? 'selected' : '',item.key)
      .replace('type="button"','type="button" aria-pressed="' + (item.key === metric.key) + '"')).join('') + '</div></details>';
  if (!records.length) return '<section class="card"><div class="card-head"><h2>Progreso</h2>' + selector +
    '</div>' + empty('Sin registros de ' + esc(metric.label.toLocaleLowerCase('es')) + '.') + btn('Ver mediciones','view','',3) + '</section>';
  const values = records.map(row => Number(row[metric.key]));
  const last = values.at(-1), unit = ' ' + metric.unit;
  const delta = Math.round((last - values[0]) * 100) / 100;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min;
  const firstDay = Date.parse(records[0].date);
  const duration = Date.parse(records.at(-1).date) - firstDay;
  const points = values.map((value,index) => [duration ? 18 + (Date.parse(records[index].date)-firstDay)/duration*364 : 200,
    span ? 122 - (value-min)/span*104 : 70]);
  return '<section class="card"><div class="card-head"><h2>Progreso</h2>' + selector + '</div>' +
    '<div class="stats">' + stat('Último registro',number(last)+unit,date(records.at(-1).date)) +
    stat('Cambio',records.length > 1 ? (delta > 0 ? '+' : '')+number(delta)+unit : '—','Desde la primera medición') +
    stat('Mediciones',records.length,'Fechas registradas') + '</div>' +
    '<svg class="chart" viewBox="0 0 400 140" role="img" aria-label="' + esc(metric.label + ' de ' + number(values[0])+unit + ' a ' + number(last)+unit) +
    '"><path d="M18 20H382 M18 70H382 M18 120H382" stroke="#e7e7ea"/><polyline points="' +
    points.map(point => point.join(',')).join(' ') + '" fill="none" stroke="#957641" stroke-width="3"/>' +
    points.map(([x,y])=>'<circle cx="'+x+'" cy="'+y+'" r="3" fill="#957641"/>').join('') + '</svg>' +
    '<div class="actions">' + btn('Ver historial de mediciones','view','',3) + '</div></section>';
}
function resources() {
  const library = [['video', 'Vídeos de técnica'], ['nutrition', 'Materiales de alimentación']].map(([type, label]) => {
    const items = data.resources.filter(item => item.type === type && (type !== 'video' || !videoGroup || item.category === videoGroup));
    return '<section class="card"><h2>' + label + '</h2>' +
      (type === 'video' ? '<label>Grupo muscular <select id="video-group">' + [['','Todos'],...muscleGroups.map(group => [group,group])].map(([value,name]) => '<option value="' + esc(value) + '"' + (videoGroup === value ? ' selected' : '') + '>' + esc(name) + '</option>').join('') + '</select></label>' : '') +
      (items.map(item => '<article class="library-item"><div><h3>' + esc(item.title) + '</h3>' + (item.category ? '<small class="muted">' + esc(item.category) + '</small>' : '') +
        (item.note ? '<p class="muted">' + esc(item.note) + '</p>' : '') + '</div><div class="actions">' +
        external(type === 'video' ? 'Ver vídeo' : 'Abrir material', item.link) +
        (role === 'coach' ? btn('Editar', 'edit-resource', '', item.id) : '') + '</div></article>').join('') ||
        '<p class="muted">Aún no hay recursos en esta sección.</p>') + '</section>';
  }).join('');
  return library + '<section class="card"><h2>Primeros pasos</h2><details class="resource"><summary>Registrar un entrenamiento</summary><p>Elige tu día, anota el peso, las repeticiones, el RIR de cada serie. Se marcará como hecha automáticamente. Usa Iniciar descanso para contar el tiempo pautado.</p></details><details class="resource"><summary>Enviar la revisión semanal</summary><p>Completa tu revisión y pulsa Enviar semana. Tu entrenador podrá comentarla, aprobarla y guardarla en tu historial.</p></details><details class="resource"><summary>Añadir la app al iPhone</summary><p>Abre la app en Safari. Pulsa Compartir y después Añadir a pantalla de inicio.</p></details></section>';
}
const captions = ['Consulta los días y los ejercicios de la rutina.','Consulta las pautas de alimentación.','Sigue los cambios a partir de las mediciones registradas.','Consulta y registra tus medidas.','Consulta lo registrado y el estado de la revisión.','Aprende a usar tu espacio de seguimiento.', ''];
const planPrice = plan => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(plan.priceCents / 100);
function subscriptionDetails(plan) {
  if (!plan) return '<p class="muted">Sin plan asignado.</p>';
  const price = planPrice(plan);
  return '<h3>' + esc(plan.name) + '</h3><p>' + price + ' · ' + esc(planPeriods[plan.period]) + '</p>' +
    (plan.includes.length ? '<ul class="plan-includes">' + plan.includes.map(item => '<li>' + esc(item) + '</li>').join('') + '</ul>' : '') +
    (plan.startedOn ? '<p class="muted">Alta ' + date(plan.startedOn) + '</p>' : '') +
    (plan.renewalOn ? '<p><strong>Vence el ' + date(plan.renewalOn) + '</strong></p>' : '') +
    (plan.graceUntil ? '<p class="muted">Puede pagar hasta el ' + date(addBillingDays(plan.graceUntil, -1)) + ' inclusive.</p>' : '') +
    (plan.paymentStatus === 'unpaid' ? '<span class="badge gray">No pagado</span>' :
      membershipStatus(plan) === 'expired' ? '<span class="badge gray">Vencido</span>' : '');
}
function planChangePanel(client) {
  const change = client.planChange;
  const renewal = client.subscription?.renewalOn;
  const states = {
    pending: 'Pendiente de revisión',
    approved: 'Aprobado. Se aplicará al registrar el pago de la renovación.',
    rejected: 'Solicitud rechazada',
    applied: 'Cambio aplicado',
    superseded: 'La solicitud se cerró al cambiar el plan desde la ficha.'
  };
  return (change ? '<div class="plan-change-status"><h3>Cambio a ' + esc(change.targetPlan.name) +
    '</h3><p>' + esc(states[change.status] || '') + '</p>' +
    (role === 'coach' && change.status === 'pending' ? '<p class="muted">Revisar el ' + date(change.reviewOn) + '</p>' +
      '<div class="actions">' + btn('Revisar solicitud','show-event','',change.id) + '</div>' : '') + '</div>' : '') +
    (role === 'client' && renewal ? (canRequestPlanChange({ ...client, accessEnabled: Boolean(session) }) && data.planOptions?.length ?
      btn('Solicitar cambio de plan','request-plan-change','primary') :
      billingToday() < addBillingDays(renewal,-7) ?
        '<p class="muted">Podrás solicitar un cambio del ' + date(addBillingDays(renewal,-7)) + ' al ' + date(renewal) + ' inclusive.</p>' : '') : '');
}
function membershipActions(client) {
  const plan = client.subscription;
  if (!plan) return '';
  if (!plan.startedOn) return '<p class="muted">Configura la fecha de alta desde Editar ficha.</p>';
  if (!plan.renewalOn) return '';
  return planChangePanel(client) + '<div class="actions">' + btn('Registrar pago','membership-action','primary',client.id + '|paid') +
    (plan.graceUntil || plan.paymentStatus === 'unpaid' ? '' : btn('Dar 5 días','membership-action','',client.id + '|grace')) +
    (plan.paymentStatus === 'unpaid' ? '' : btn('Marcar no pagado','membership-action','danger',client.id + '|unpaid')) + '</div>';
}
function benefitRow(value = '') {
  return '<div class="benefit-row" data-benefit-row>' +
    '<input aria-label="Prestación" name="benefit" maxlength="240" value="' + esc(value) + '" placeholder="Ej. Revisión semanal">' +
    '<button type="button" class="btn" aria-label="Quitar prestación" data-action="remove-benefit">−</button></div>';
}
function benefitFields(includes) {
  return '<fieldset class="full plan-benefits" data-benefits><legend>Qué incluye</legend>' +
    '<div data-benefit-list>' + (includes?.length ? includes : ['']).map(benefitRow).join('') + '</div>' +
    btn('+ Añadir prestación','add-benefit') + '</fieldset>';
}
function plansPage() {
  return head('', 'Tarifas', '', btn('Cargar tarifas de ejemplo','demo-memberships') + btn('+ Nueva tarifa', 'edit-plan', 'primary')) +
    '<div class="workspace-grid">' + ((data.plans || []).map(plan =>
      '<section class="card glass-panel">' + subscriptionDetails(plan) +
      '<div class="actions">' + btn('Editar tarifa','edit-plan','',plan.id) + '</div></section>'
    ).join('') || '<section class="card"><p class="muted">Crea una tarifa para asignarla desde la ficha de un cliente.</p></section>') + '</div>';
}
const coachUi = { btn, esc, longDate, date, initials, badge, number, head, eventItem: eventListItem, progress: weeklyProgress, subscriptionDetails, membershipActions, canAssignTemplate };
function templateIcon(label, action, value, icon, state = '') {
  return '<button type="button" class="btn template-icon" title="' + esc(label) + '" aria-label="' + esc(label) +
    '" data-action="' + action + '" data-value="' + esc(value) + '"' + state + '><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    (icon === 'pencil' ? '<path d="m15 5 4 4M4 20l4-.8L20 7l-4-4L4.8 15.8z"/>' :
      '<circle cx="9" cy="7" r="3"/><path d="M3 19v-2a6 6 0 0 1 11-3m5-1v6m-3-3h6"/>') +
    '</svg></button>';
}

function templateDetail(template) {
  const days = [...new Set(template.plans.map(plan => plan.day))];
  return '<div class="actions template-back">' + btn('‹ Plantillas','close-template','',template.id) + '</div>' +
    head('Plantilla', esc(template.name), template.plans.length + ' ejercicios',
      templateIcon('Editar plantilla','toggle-template-edit',template.id,'pencil',' aria-pressed="' + templateEditMode + '"') +
      (template.plans.length ? templateIcon('Asignar plantilla','apply-template',template.id,'assign') : '')) +
    (templateEditMode ? '<div class="actions template-back">' + btn('Renombrar','new-template','',template.id) +
      btn('+ Añadir ejercicio','template-exercise','primary') + '</div>' : '') +
    (days.map(label => '<section class="card"><h2>' + esc(label) + '</h2>' +
      template.plans.map((plan,index) => ({ plan,index })).filter(({plan}) => plan.day === label).map(({plan,index}) =>
        '<article class="library-item"><div><h3>' + esc(plan.name) + '</h3><p class="muted">' +
        esc(plan.setCount) + ' × ' + esc(plan.targetReps) +
        (plan.target !== '' && plan.target != null ? ' · ' + number(plan.target) + ' kg' : '') +
        (plan.restSeconds ? ' · ' + number(plan.restSeconds) + ' s de descanso' : '') + '</p>' +
        (plan.coachNote ? '<p class="record">' + esc(plan.coachNote) + '</p>' : '') + '</div>' +
        (templateEditMode ? '<div class="actions">' + btn('Editar','template-exercise','',index) +
          btn('Quitar','remove-template-exercise','danger',index) + '</div>' : '') + '</article>').join('') +
      '</section>').join('') || '<section class="card">' + empty('Aún no hay ejercicios en esta plantilla.') + '</section>');
}

function templatesPage() {
  const templates = data.templates || [];
  const selected = templates.find(item => item.id === editingTemplateId);
  if (selected) return templateDetail(selected);
  const settings = rmSettings(data.rmSettings);
  return head('', 'Configurador de rutinas', '',
    btn('+ Nueva plantilla','new-template','primary') +
    (['demo','cloudflare'].includes(authMode) ? btn('Cargar datos ficticios','load-sample') : '')) +
    '<section class="card"><div class="card-head"><h2>Cálculo de 1RM</h2>' + btn('Configurar 1RM','rm-settings') +
    '</div><p>' + rmFormulas[settings.formula] + ' · ' + 'Peso, repeticiones y RIR' +
    ' · Hasta ' + settings.maxReps + ' repeticiones en la fórmula</p></section>' +
    '<section class="card"><h2>Plantillas</h2><div class="template-grid">' + (templates.map(template =>
      '<button class="template-card" type="button" data-action="open-template" data-value="' + esc(template.id) +
      '"><span><strong>' + esc(template.name) + '</strong><small>' + new Set(template.plans.map(plan => plan.day)).size +
      ' días · ' + template.plans.length + ' ejercicios</small></span><span class="template-card-arrow" aria-hidden="true">›</span></button>'
    ).join('') || empty('Aún no hay plantillas.')) + '</div></section>';
}
function catalog() {
  return data.exerciseCatalog ?? starterExercises;
}
function exerciseCatalogPage() {
  const groups = catalogGroup ? [catalogGroup] : muscleGroups;
  return head('', 'Ejercicios', 'Organiza los ejercicios que asignas a tus clientes.', btn('+ Nuevo ejercicio','catalog-exercise','primary')) +
    '<section class="card">' + selectField('catalog-group','Grupo muscular',[['','Todos'],...muscleGroups.map(group => [group,group])],catalogGroup) +
    '</section><div class="workspace-grid">' + groups.map(group => {
      const items = catalog().filter(item => item.group === group).sort((a,b) => a.name.localeCompare(b.name,'es'));
      return '<section class="card glass-panel"><h2>' + esc(group) + '</h2>' +
        (items.map(item => '<article class="library-item"><div><h3>' + esc(item.name) + '</h3>' +
          (item.coachNote ? '<p class="muted">' + esc(item.coachNote) + '</p>' : '') + '</div>' +
          btn('Editar','catalog-exercise','',item.id) + '</article>').join('') || empty('Aún no hay ejercicios.')) + '</section>';
    }).join('') + '</div>';
}
const coachPages = { home: 'Inicio', agenda: 'Agenda', clients: 'Clientes', reviews: 'Revisiones', templates: 'Rutinas', exercises: 'Ejercicios', plans: 'Tarifas', resources: 'Recursos' };
const coachIcons = {
  home: '<path d="m3 10 9-7 9 7M5 9v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 21v-6a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v6"/>',
  agenda: '<path d="M11 21H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v2M7 3v4m10-4v4M3 10h18"/><circle cx="17.5" cy="17.5" r="4.25"/><path d="M17.5 15.5v2.2l1.5 1"/>',
  clients: '<circle cx="9" cy="8" r="3"/><path d="M2.5 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1m.5-15a3 3 0 0 1 0 6m5.5 9v-1a5 5 0 0 0-3.5-4.8"/>',
  reviews: '<rect x="3.5" y="3" width="12" height="15" rx="2"/><path d="M15.5 6H18a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-1m-.5-7 2 2 3.5-4"/>'
};

const managementPages = ['templates', 'exercises', 'plans', 'resources'];
const compactSidebar = () => window.matchMedia('(max-width: 700px)').matches;

function managementNav() {
  const active = managementPages.includes(view);
  return '<details class="nav-group' + (active ? ' nav-group-current' : '') + '"' +
    (managementOpen && !compactSidebar() ? ' open' : '') + '><summary>' +
    '<span class="nav-group-symbol" aria-hidden="true">⚙</span><span>Gestión</span>' +
    '<span class="nav-group-chevron" aria-hidden="true"></span></summary><div class="nav-group-items">' +
    managementPages.map(value => navButton(coachPages[value], value, view === value)).join('') + '</div></details>';
}

function adminProfile() {
  if (data.adminProfile) return data.adminProfile;
  const [firstName, ...lastName] = (session?.name || 'David').split(/\s+/);
  return { firstName, lastName: lastName.join(' ') };
}

const clientSections = [
  ['0', 'Entreno', 'Entrenamiento', '<path d="M7 12h10M4 9h3v6H4zM17 9h3v6h-3zM2 10v4m20-4v4"/>'],
  ['1', 'Comida', 'Alimentación', '<path d="M12 8c-5-4-10-.4-8 6 1.1 3.6 3.3 6.5 5.3 6.5 1.1 0 1.7-.7 2.7-.7s1.6.7 2.7.7c2 0 4.2-2.9 5.3-6.5 2-6.4-3-10-8-6Zm0 0c0-2 1.2-4 4-5"/>'],
  ['4', 'Revisión', 'Revisión semanal', '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M7.5 3.5v3m9-3v3m-13 3h17m-12 5 2 2 4.5-4.5"/>'],
  ['3', 'Medidas', 'Mediciones', '<path d="M3 9a4 4 0 0 1 4-4h5a4 4 0 0 1 4 4v3h4a1 1 0 0 1 1 1v3H7a4 4 0 0 1-4-4V9Z"/><circle cx="8" cy="10" r="1.5"/><path d="M12 13v3m4-3v3"/>'],
  ['6', 'Mi plan', 'Mi plan', '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3 10h18m-14 4h3m5 .5 1 1 2-2"/>'],
  ['2', 'Evolución', 'Mi evolución', '<path d="M4 4v16h16M7 15l4-4 3 2 5-6m-4 0h4v4"/>']
];

function clientNavigation() {
  return clientSections.map(([value, shortLabel, label, icon]) => {
    const active = view === value;
    return '<button type="button" class="client-nav-item' + (active ? ' active' : '') + '"' +
      (active ? ' aria-current="page"' : '') + ' aria-label="' + esc(label) + '" data-action="view" data-value="' + value + '">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      icon + '</svg><span class="client-nav-short" aria-hidden="true">' + esc(shortLabel) +
      '</span><span class="client-nav-full" aria-hidden="true">' + esc(label) + '</span></button>';
  }).join('');
}
function clientProfileName(member) {
  if (member.firstName && member.lastName && member.name === member.firstName + ' ' + member.lastName) {
    return { firstName: member.firstName, lastName: member.lastName };
  }
  const [firstName, ...lastName] = member.name.trim().split(/\s+/);
  return { firstName, lastName: lastName.join(' ') };
}

function render() {
  const c = client();
  const isHome = view === 'home' && role === 'coach';
  const isManagement = role === 'coach' && Object.hasOwn(coachPages, view);
  const isProfile = view === 'profile' && role === 'coach';
  const dashboardEnter = isHome && !dashboardVisible;
  dashboardVisible = isHome;
  const index = Number(view);
  const inClient = !isManagement && (isProfile || index < 5);
  const action = {
    0: role === 'coach' && c?.week.status === 'active' ? btn('+ Añadir ejercicio','new-exercise','primary') + btn('Guardar como plantilla','save-template') +
      (canAssignTemplate(c) ? btn('Asignar plantilla','assign-client-template') : '') : '',
    3: role === 'client' ? btn('+ Nueva medición','measure','primary') : '',
  }[index] || '';
  const coachView = {
    home: () => dashboard({ data: { ...data, agenda: coachAgenda(data) }, ui: coachUi, today: dateKey(new Date()), name: adminProfile().firstName }),
    agenda: agendaPage,
    templates: templatesPage,
    plans: plansPage,
    exercises: exerciseCatalogPage,
    resources: () => head('', 'Recursos', '', btn('+ Añadir recurso','new-resource','primary')) + resources(),
    clients: () => clientDirectory({ data, ui: coachUi, query: clientQuery, filter: clientFilter }),
    reviews: () => reviewInbox({ data, ui: coachUi, filter: reviewFilter }),
    profile: () => clientProfile({ client: c, data: { ...data, agenda: coachAgenda(data) }, ui: coachUi, signedIn: ['google', 'cloudflare'].includes(authMode), googleLoginEnabled })
  }[view];
  const content = coachView ? coachView() :
    head(role === 'client' && index === 0 ? '¡Bienvenido, ' + esc(clientProfileName(c).firstName) + '!' : esc(c.name),
      sections[index] || 'Mi plan', role === 'client' && index === 0 ? '' : captions[index], action) +
    (index === 6 ? '<section class="card">' + subscriptionDetails(c.subscription) + planChangePanel(c) + '</section>' :
      [training, nutrition, evolution, measurements, review][index](c));
  const clientTabs = role === 'coach' && inClient
    ? '<nav class="record-nav" aria-label="Ficha del cliente">' + navButton('Ficha','profile') + sections.slice(0, 5).map(navButton).join('') + '</nav>' : '';
  const navigation = role === 'coach'
    ? Object.entries(coachPages).filter(([value]) => !managementPages.includes(value))
      .map(([value, label]) => navButton(label, value, view === value || (value === 'clients' && inClient), coachIcons[value])).join('') +
      managementNav()
    : clientNavigation();
  const breadcrumb = isManagement ? coachPages[view] : isProfile ? esc(c.name) :
    (inClient ? esc(c.name) + ' / ' : '') + (sections[index] || 'Mi plan');
  const account = session ? '<div class="notice-center" data-notice-center>' + noticeCenter() + '</div>' +
    '<details class="account-menu"><summary title="Mi cuenta" aria-label="Mi cuenta">' +
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.25"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/></svg>' +
    '</summary><div class="account-menu-items">' +
    btn('Editar perfil',role === 'coach' ? 'edit-admin-profile' : 'edit-client-profile') +
    (authMode === 'cloudflare' || role === 'client' ? btn('Cambiar contraseña','change-password') : '') +
    btn('Salir', 'sign-out') + '</div></details>' : '<select aria-label="Vista de demostración" id="role"><option value="coach" '+(role==='coach'?'selected':'')+'>Vista entrenador</option><option value="client" '+(role==='client'?'selected':'')+'>Vista cliente</option></select>';
  app.innerHTML = '<div class="shell' + (role === 'coach' ? ' dashboard-shell' : ' client-shell') + '"><aside class="sidebar"><div class="brand">' + brandLockup + '</div><div class="mobile-brand"><img src="./icon-192.png" width="32" height="32" alt=""><span>DL Training</span></div>'+
    '<p class="nav-label">SEGUIMIENTO</p><nav class="nav" aria-label="Secciones">'+navigation+'</nav><div class="sidebar-foot"><strong>David Llanos · Coaching</strong><small>'+
    (session ? esc(session.email) : 'Demo · Datos de este navegador')+'</small></div></aside>'+
    '<div class="main"><header class="topbar"><div class="crumb">Coaching / '+breadcrumb+'</div><div class="role">'+account+
    '</div></header>'+
    '<main class="content' + (role === 'coach' ? ' dashboard' : '') + (dashboardEnter ? ' dashboard-enter' : '') + '">' +
    clientTabs + content + '</main></div></div>';
  for (const active of app.querySelectorAll('.nav button.active, .record-nav button.active')) {
    const nav = active.parentElement;
    if (nav.scrollWidth > nav.clientWidth) nav.scrollLeft = Math.max(0, active.offsetLeft - nav.offsetLeft - 12);
  }
  updateRest();
  if (authMode === 'cloudflare' && role === 'client' && index === 0) void loadPreviousTraining(c);
}
function navButton(label,value, current, icon = '') {
  const active = typeof current === 'boolean' ? current : String(value) === view;
  return '<button type="button" class="'+(active?'active':'')+'" '+(active?'aria-current="page" ':'')+'data-action="view" data-value="'+value+'">'+
    (icon ? '<svg class="workspace-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      icon + '</svg>' : '') + label + '</button>';
}
function dialog(title, body, kind, label = 'Guardar', id = '') {
  modal.innerHTML = '<form data-form="'+kind+'" data-id="'+esc(id)+'"><h2 id="dialog-title">'+title+'</h2><div class="form-grid">'+body+'</div><div class="modal-actions">'+btn(label?'Cancelar':'Cerrar','close')+(label?'<button class="btn primary">'+label+'</button>':'')+'</div></form>';
  if (!modal.open) modal.showModal();
}
function exerciseDialog(id) {
  const e = client().week.exercises.find(item => item.id === id);
  dialog(e?'Editar ejercicio':'Añadir ejercicio', exerciseFields(e, day || client().week.exercises[0]?.day, Boolean(e)),
    'exercise','Guardar ejercicio',e?.id);
}
function catalogOptions(group, choiceLabel = 'Elegir ejercicio') {
  return [['',choiceLabel], ...catalog().filter(item => !group || item.group === group)
    .sort((a,b) => a.name.localeCompare(b.name,'es')).map(item => [item.id,item.name])];
}
function exerciseFields(e, defaultDay, lockIdentity = false) {
  const selected = catalog().find(item => item.id === e?.exerciseId && item.name === e.name) ||
    (lockIdentity && e ? catalog().find(item => item.name === e.name) : null);
  const group = selected?.group || e?.muscleGroup || '';
  return selectField('exerciseGroup','Filtrar por grupo muscular',[['','Todos'],...muscleGroups.map(item => [item,item])],group) +
    selectField('catalogExercise','Elegir del catálogo',catalogOptions(group, lockIdentity && !selected ? e.name : 'Elegir ejercicio'),selected?.id) +
    (lockIdentity ? field('originalExercise','', 'type="hidden"',e.name) +
      field('originalVideo','', 'type="hidden"',e.videoId) +
      field('originalNote','', 'type="hidden"',e.coachNote) : '') +
    field('day','Día','required maxlength="80" placeholder="Día 1 · Tren inferior"',e?.day || defaultDay)+
    field('name','Ejercicio',lockIdentity ? 'readonly' : 'required maxlength="100"',e?.name)+
    field('setCount','Número de series','required type="number" min="1" max="'+maxSets+'" step="1" inputmode="numeric"',e?.sets?.length ?? e?.setCount ?? 3)+
    field('targetReps','Repeticiones objetivo por serie','required maxlength="40" placeholder="10 o 8–12"',e?.targetReps)+
    field('restSeconds','Descanso (segundos)','type="number" min="0" max="3600" step="1" inputmode="numeric"',e?.restSeconds || '')+
    field('target','Carga objetivo (kg)','type="number" min="0" max="999" step="any" inputmode="decimal"',e?.target)+
    selectField('videoId','Vídeo de técnica', [['', 'Sin vídeo'], ...data.resources.filter(item => item.type === 'video').map(item => [item.id, item.title])], e?.videoId)+
    area('coachNote','Indicaciones para el cliente',e?.coachNote,'maxlength="800" placeholder="Ej. Baja lento y mantén la técnica."');
}

function exercisePlan(values, existing) {
  const { exerciseGroup, catalogExercise, originalExercise, originalVideo, originalNote, ...details } = values;
  const item = catalog().find(entry => entry.id === catalogExercise && entry.name === values.name) ||
    catalog().find(entry => entry.id === existing?.exerciseId && entry.name === values.name);
  return {
    ...details, setCount: Number(values.setCount), restSeconds: Number(values.restSeconds),
    restNote: values.restSeconds === '' ? existing?.restNote || '' : '',
    exerciseId: item?.id || '', muscleGroup: item?.group || ''
  };
}
function weeklyReviewDialog() {
  const rule = data.weeklyReview;
  const days = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
  dialog('Horario semanal de revisión',
    selectField('weekday','Día de la semana',[['','Desactivado'],...days.map((day,index) => [index,day])],rule?.weekday ?? 0) +
    field('time','Hora','required type="time"',rule?.time || '19:00') +
    '<p class="full muted">Este horario se aplica a todos los clientes. Si cambias la fecha de un cliente, su revisión mantiene esa excepción.</p>',
    'weekly-review','Guardar horario');
}

function scheduleReviewsDialog(id) {
  const member = data.clients.find(item => item.id === id);
  if (!member) return;
  const entry = reviewForClient(data.agenda, member) || weeklyReview(data, member);
  const today = dateKey(new Date());
  dialog('Programar revisión',
    field('owner','', 'type="hidden"', member.id) + '<p class="full">' + esc(member.name) + '</p>' +
    field('date','Día de revisión','required type="date" min="' + today + '"',entry?.date >= today ? entry.date : today) +
    field('time','Hora','required type="time"',entry?.time || data.weeklyReview?.time || '17:00'),
    'schedule-reviews','Guardar fecha');
}

function setReviewDate(workspace, client, date, time) {
  const current = reviewForClient(workspace.agenda, client) || weeklyReview(workspace, client);
  const timing = { date, time, reviewWeek: client.week.number, updatedAt: new Date().toISOString() };
  const existing = current && workspace.agenda.find(item => item.id === current.id);
  if (existing) Object.assign(existing, timing);
  else workspace.agenda.push({ id: current?.id || uid(), type: 'review', clientId: client.id,
    duration: 30, reminder: 15, link: '', notes: '', ...timing });
}

function eventDialog(entry) {
  dialog(entry ? 'Editar cita' : 'Nueva cita',
    selectField('type', 'Tipo', Object.entries(eventTypes), entry?.type) +
    selectField('clientId', 'Cliente', data.clients.map(item => [item.id, item.name]), entry?.clientId || clientId) +
    field('date', 'Fecha', 'required type="date"', entry?.date || agendaDate) +
    field('time', 'Hora', 'required type="time"', entry?.time || '10:00') +
    field('duration', 'Duración (minutos)', 'required type="number" min="5" max="480" step="1" inputmode="numeric"', entry?.duration ?? 30) +
    selectField('reminder', 'Aviso en el calendario', [['0', 'Sin aviso'], ['15', '15 minutos antes'], ['60', '1 hora antes'], ['1440', '1 día antes']], entry?.reminder ?? 15) +
    '<div class="full">' + field('link', 'Enlace de la llamada', 'type="url" maxlength="1000" placeholder="https://…"', entry?.link) + '</div>' +
    area('notes', 'Notas privadas de la cita', entry?.notes, 'maxlength="800"'),
    'event', 'Guardar cita', entry?.id);
}

function eventDetails(entry) {
  const assigned = data.clients.find(item => item.id === entry.clientId);
  const message = eventMessage(entry, assigned);
  const email = encodeURIComponent(assigned.email).replace('%40', '@');
  const mailto = 'mailto:' + email + '?subject=' + encodeURIComponent(eventTypes[entry.type] + ' · David Llanos Coaching') + '&body=' + encodeURIComponent(message);
  const id = entry.id;
  dialog(esc(eventTypes[entry.type] + ' · ' + assigned.name),
    '<div class="full"><p class="agenda-heading"><strong>' + longDate(entry.date) + ' · ' + esc(entry.time) + '</strong><br>' +
    entry.duration + ' min' + ((entry.cancelled || entry.completed) ? ' · ' + appointmentStatus(entry) : '') + '</p>' +
    (entry.notes ? '<p class="record">' + esc(entry.notes) + '</p>' : '') +
    '<div class="actions">' + btn('Editar cita', 'edit-event', '', id) +
    (entry.completed ? '' : btn(entry.cancelled ? 'Reactivar cita' : 'Cancelar cita', 'toggle-event', '', id)) +
    (!entry.cancelled ? btn(entry.completed ? 'Reabrir cita' : 'Marcar realizada', 'complete-event', '', id) : '') +
    (!entry.cancelled && !entry.completed ? btn('Añadir a mi calendario', 'export-event', '', id) + external('Abrir enlace', entry.link) : '') +
    (entry.type === 'review' && !entry.cancelled ? btn('Ver revisión semanal', 'open-review', '', assigned.id) : '') +
    (entry.type === 'review' && !entry.cancelled && !entry.completed && assigned.week.status === 'active' ? postponeButtons(id) : '') +
    '</div>' +
    (!entry.cancelled && !entry.completed ? '<div class="appointment-message">' + area('message', 'Mensaje para el cliente', message, 'id="event-message" readonly') +
      '<div class="actions">' + btn('Copiar mensaje', 'copy-message', '', id) +
      '<a class="btn" href="' + esc(mailto) + '">Abrir borrador de correo</a></div></div>' : '') + '</div>',
    'event-details', '');
}

function resourceDialog(item) {
  dialog(item ? 'Editar recurso' : 'Añadir recurso',
    selectField('type', 'Tipo', Object.entries(resourceTypes), item?.type) +
    selectField('category','Grupo muscular',[['','Sin categoría'],...muscleGroups.map(group => [group,group])],item?.category) +
    field('title', 'Título', 'required maxlength="120"', item?.title) +
    '<div class="full">' + field('link', 'Enlace de vídeo o material',
      (authMode === 'cloudflare' ? '' : 'required ') + 'type="url" maxlength="1000" placeholder="https://…" ',
      item?.link?.startsWith('/api/videos/') ? '' : item?.link) + '</div>' +
    (authMode === 'cloudflare' ? '<label class="full">Subir un vídeo privado (MP4, hasta 25 MiB)' +
      '<input type="file" name="videoFile" accept="video/mp4,.mp4"></label>' +
      (item?.link?.startsWith('/api/videos/') ? '<p class="full">El recurso ya tiene un vídeo privado.</p>' : '') : '') +
    area('note', 'Descripción', item?.note, 'maxlength="500"'),
    'resource', 'Guardar recurso', item?.id);
}

function clientDialog(item, invite = false) {
  dialog(item ? 'Editar ficha' : 'Nuevo cliente',
    (invite ? '<p class="full">Al crearlo se habilita su acceso y se genera la invitación con una contraseña temporal. ' +
      'Podrá entrar con ese correo y contraseña y tendrá que cambiarla al entrar.</p>' +
      '<input type="hidden" name="invite" value="1">' : '') +
    field('name', 'Nombre', 'required maxlength="100"', item?.name) +
    field('email', 'Correo electrónico', 'required type="email" maxlength="200"', item?.email) +
    selectField('planId','Plan contratado',[['','Sin plan'],...(data.plans || []).map(plan => [plan.id,plan.name])],item?.subscription?.id) +
    field('startedOn','Fecha de alta del plan','type="date"',item?.subscription?.startedOn || item?.createdOn || billingToday()) +
    area('goal', 'Objetivo', item?.goal, 'maxlength="300"') +
    area('coachNotes', 'Notas privadas del entrenador', item?.coachNotes, 'maxlength="2000"'),
    'client', item ? 'Guardar ficha' : invite ? 'Crear e invitar' : 'Crear ficha', item?.id);
}

function invitationDialog(item, credential = null) {
  const address = encodeURIComponent(item.email).replace('%40', '@');
  const subject = 'Tu acceso a David Llanos Coaching';
  const invite = credential
    ? 'Hola, ' + item.name + '.\n\nYa tienes acceso a David Llanos Coaching.\n\nEntra en ' + location.origin + '/ con:\n' +
      '· Correo: ' + item.email + '\n· Contraseña temporal: ' + credential.password + '\n\n' +
      'Al entrar te pedirá crear tu propia contraseña. La temporal caduca el ' + date(new Date(credential.expires).toISOString()) + '.\n' +
      'Si prefieres usar Google, también puedes entrar con la cuenta de Google de ' + item.email + '.'
    : 'Hola, ' + item.name + '.\n\nYa tienes acceso a David Llanos Coaching. Entra en ' + location.origin + '/ con tu correo ' +
      item.email + (googleLoginEnabled ? ' (con tu contraseña, o con Google si usas ese correo).' : ' (con tu contraseña).');
  const email = 'mailto:' + address + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(invite);
  const gmail = 'https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(item.email) +
    '&su=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(invite);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  dialog('Compartir invitación', '<div class="full"><p>El acceso está habilitado para <strong>' + esc(item.email) +
    '</strong>.</p>' + (credential ? '<p class="muted"><strong>Importante:</strong> la contraseña temporal solo se muestra ahora. ' +
      'Cópiala en el mensaje y envíasela a la persona; si se pierde, genera otra.</p>' : '') +
    (local ? '<p class="muted"><strong>Aviso:</strong> este CRM está abierto en tu ordenador (' + esc(location.host) +
      '), así que ese enlace solo funciona aquí. Para que ' + esc(item.name) + ' entre desde su móvil, el CRM debe estar publicado con HTTPS.</p>' : '') +
    area('message', 'Mensaje de invitación', invite, 'id="event-message" readonly') +
    '<div class="actions appointment-message">' + btn('Copiar mensaje', 'copy-message') +
    external('Abrir en Gmail', gmail, 'btn primary') +
    '<a class="btn" href="' + esc(email) + '">Abrir en otra app de correo</a>' +
    (credential ? '' : btn('Generar contraseña temporal', 'reset-password')) + '</div></div>', 'event-details', '');
}

async function issueCredential(item) {
  try {
    const response = await fetch('/api/admin/credentials', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: item.id }), signal: AbortSignal.timeout(15_000)
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    return result;
  } catch (error) {
    notify(error.message || 'No se pudo generar la contraseña temporal.');
    return null;
  }
}

async function showInvitation(item) {
  invitationDialog(item, await issueCredential(item));
}

async function requestHistory(clientId, params = {}) {
  const search = new URLSearchParams({ client: clientId, ...params });
  const response = await fetch('/api/training-history?' + search, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error('No se pudo cargar el historial. Vuelve a intentarlo.');
  return response.json();
}

function priorTitle(record) {
  return '<p class="footer-note prior-title">Último registro de este ejercicio · Semana ' + esc(record.week) + '</p>';
}

async function loadPreviousTraining(member) {
  if (!app.querySelector('[data-prior-exercise]')) return;
  const key = JSON.stringify([member.id, member.week.number, member.week.exercises.map(({ id, planId, day, name }) => [id, planId, day, name])]);
  if (previousTraining?.key !== key) previousTraining = { key, request: requestHistory(member.id, { previous: '1' }) };
  const lookup = previousTraining;
  try {
    const { previous } = await lookup.request;
    if (previousTraining !== lookup || client()?.id !== member.id || client().week.number !== member.week.number || view !== '0') return;
    for (const slot of app.querySelectorAll('[data-prior-exercise]')) {
      const record = Object.hasOwn(previous, slot.dataset.priorExercise) && previous[slot.dataset.priorExercise];
      if (!record) continue;
      const body = slot.closest('.exercise-body');
      [...body.querySelectorAll('.set-row')].forEach((row, index) => {
        row.insertAdjacentHTML('afterend', seriesReference(record.exercise.sets[index], index + 1));
      });
      slot.outerHTML = priorTitle(record) + legacyLog(record.exercise.legacy);
    }
  } catch {
    if (previousTraining === lookup) previousTraining = undefined;
  }
}

async function showHistory(member, entry) {
  if (!member) return;
  dialog('Historial de ' + esc(member.name), '<p class="full" role="status">Cargando historial…</p>', 'history', '');
  const loading = modal.firstElementChild;
  try {
    const result = authMode === 'cloudflare' ? await requestHistory(member.id, entry === undefined ? {} : { entry }) :
      (entry === undefined ? { weeks: member.history.map((week, position) => ({ ...week, position })) } : { week: member.history[Number(entry)] });
    if (!modal.open || modal.firstElementChild !== loading) return;
    if (entry !== undefined) {
      if (!result.week) throw Error('Esa semana ya no está disponible.');
      historyDialog(result.week, member.id);
      return;
    }
    const items = result.weeks.map(week => '<button type="button" class="history" data-action="history-entry" data-value="' +
      esc(member.id) + '" data-entry="' + esc(week.position) + '"><strong>Semana ' + esc(week.number) + '</strong>' +
      (week.archivedAt ? '<span class="muted">' + date(week.archivedAt) + '</span>' : '') + '</button>').join('');
    dialog('Historial de ' + esc(member.name), '<div class="full">' +
      (items || '<p class="muted">Todavía no hay semanas archivadas.</p>') + '</div>', 'history', '');
  } catch (error) {
    if (!modal.open || modal.firstElementChild !== loading) return;
    dialog('Historial de ' + esc(member.name), '<div class="full"><p role="status">' + esc(error.message) +
      '</p>' + btn('Volver a intentar', 'open-history', '', member.id) + '</div>', 'history', '');
  }
}

function historyDialog(week, memberId) {
  dialog('Semana ' + week.number,
    '<div class="full">' + btn('Volver al historial', 'open-history', '', memberId) +
    readReview(week) + '<h3>Entrenamiento</h3>' + workoutLog(week) + '</div>', 'history', '');
}

function refreshAgenda(animated = true) {
  app.querySelector('.agenda-grid').outerHTML = calendarPanel();
  const agenda = app.querySelector('.agenda-grid');
  if (animated) agenda.querySelector('.agenda-date-card').classList.add('agenda-reveal');
  return agenda;
}

function filterWorkspace(key, value) {
  if (key === 'client-filter') clientFilter = value;
  else reviewFilter = value;
  render();
  [...app.querySelectorAll('[data-action="' + key + '"]')].find(control => control.dataset.value === value)?.focus({ preventScroll: true });
}

function exportAppointment(entry) {
  const assigned = data.clients.find(item => item.id === entry.clientId);
  const blob = new Blob([eventCalendar(entry, assigned)], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'David-Llanos-' + entry.date + '.ics';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

async function copyAppointment() {
  const message = modal.querySelector('#event-message');
  try {
    await navigator.clipboard.writeText(message.value);
    notify('Mensaje copiado');
  } catch {
    message.focus();
    message.select();
    notify('Selecciona Copiar en tu dispositivo.');
  }
}

document.addEventListener('toggle', event => {
  if (event.target.matches?.('.nav-group') && event.target.isConnected && !compactSidebar()) {
    managementOpen = event.target.open;
  }
  if (event.target.matches?.('.notice-menu') && event.target.isConnected) {
    noticesOpen = event.target.open;
  }
}, true);
document.addEventListener('focusout', event => {
  const article = event.target.closest('.exercise');
  const button = article?.querySelector('[data-fold-when-done]');
  if (button && !article.contains(event.relatedTarget)) setExerciseExpanded(button, false);
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const popup = app.querySelector('.notice-menu[open], .account-menu[open], .metric-picker[open]');
  if (popup) {
    popup.open = false;
    if (popup.matches('.notice-menu')) noticesOpen = false;
    popup.querySelector('summary').focus();
    return;
  }
  const group = event.target.closest?.('.nav-group[open]');
  if (group) {
    group.open = false;
    group.querySelector('summary').focus();
  }
});
document.addEventListener('click', async event => {
  for (const popup of app.querySelectorAll('.notice-menu[open], .account-menu[open], .metric-picker[open]')) {
    if (!popup.contains(event.target)) {
      popup.open = false;
      if (popup.matches('.notice-menu')) noticesOpen = false;
    }
  }
  if (compactSidebar() && !event.target.closest('.nav-group')) {
    const group = app.querySelector('.nav-group[open]');
    if (group) group.open = false;
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const {action,value} = button.dataset;
  const c = client();
  switch (action) {
    case 'toggle-exercise':
      setExerciseExpanded(button, button.getAttribute('aria-expanded') !== 'true');
      break;
    case 'email-login':
      showEmailLogin();
      break;
    case 'email-link':
      showEmailLinkRequest();
      break;
    case 'login-options':
      emailLoginToken = '';
      showLogin();
      break;
    case 'edit-client-profile': {
      if (role !== 'client' || !session || !c) break;
      const profile = clientProfileName(c);
      dialog('Editar perfil',
        field('firstName','Nombre','required maxlength="80" autocomplete="given-name"',profile.firstName) +
        field('lastName','Apellidos','required maxlength="120" autocomplete="family-name"',profile.lastName) +
        '<div class="full">' + field('email','Correo de acceso','type="email" readonly',c.email) +
        '<p class="muted">Solo el entrenador puede cambiar el correo de acceso.</p></div>',
        'client-profile','Guardar perfil');
      break;
    }
    case 'edit-admin-profile': {
      if (role !== 'coach' || !session) break;
      const profile = adminProfile();
      dialog('Editar perfil',
        field('firstName','Nombre','required maxlength="80" autocomplete="given-name"',profile.firstName) +
        field('lastName','Apellidos','required maxlength="120" autocomplete="family-name"',profile.lastName),
        'admin-profile','Guardar perfil');
      break;
    }
    case 'change-password':
      if (session) dialog('Cambiar contraseña',
        '<div class="full"><label>Contraseña actual<input name="current" type="password" required maxlength="128" autocomplete="current-password"></label></div>' +
        '<div class="full"><label>Nueva contraseña<input name="password" type="password" required minlength="10" maxlength="128" autocomplete="new-password"></label></div>' +
        '<div class="full"><label>Repite la contraseña<input name="repeat" type="password" required minlength="10" maxlength="128" autocomplete="new-password"></label></div>' +
        '<p class="full access-feedback" role="status"></p>',
        'password-change','Guardar contraseña');
      break;
    case 'sign-out':
      try {
        await pendingSave;
        if (unsavedSeries.size) throw Error('Reintenta los registros pendientes antes de salir.');
        const response = await fetch('/api/logout', { method: 'POST' });
        if (!response.ok) throw Error('No se pudo cerrar sesión.');
        location.reload();
      } catch (error) { notify(error.message); }
      break;
    case 'read-notices': {
      const entries = currentNotices();
      const read = [...new Set([...readNoticeKeys(), ...entries.map(noticeKey)])].slice(-300);
      try { localStorage.setItem(noticeStorageKey(), JSON.stringify(read)); } catch {}
      noticesOpen = true;
      refreshNotices();
      break;
    }
    case 'view':
      if (role === 'coach' || [...sections.keys()].map(String).includes(value) || value === '6') navigate(value);
      break;
    case 'close': modal.close(); break;
    case 'open-client':
    case 'open-review':
      if (modal.open) modal.close();
      clientId = value;
      navigate(action === 'open-review' ? '4' : 'profile');
      break;
    case 'client-filter':
    case 'review-filter': filterWorkspace(action, value); break;
    case 'client-filter-view':
      clientFilter = value;
      clientQuery = '';
      navigate('clients');
      break;
    case 'review-filter-view':
      reviewFilter = value;
      navigate('reviews');
      break;
    case 'open-history':
    case 'history-entry': {
      const member = data.clients.find(item => item.id === value);
      await showHistory(member, action === 'history-entry' ? button.dataset.entry : undefined);
      break;
    }
    case 'open-agenda-day':
      agendaDate = value;
      agendaFilter = 'all';
      navigate('agenda');
      break;
    case 'agenda-day':
    case 'agenda-month':
    case 'agenda-today': {
      if (action === 'agenda-month') agendaDate = shiftMonth(agendaDate.slice(0, 7), Number(value)) + '-01';
      else agendaDate = action === 'agenda-today' ? dateKey(new Date()) : value;
      const agenda = refreshAgenda();
      if (action !== 'agenda-day') agenda.querySelector('.calendar-days').classList.add('agenda-reveal');
      const controls = agenda.querySelectorAll('[data-action="' + action + '"]');
      [...controls].find(control => control.dataset.value === value)?.focus({ preventScroll: true });
      break;
    }
    case 'new-event': eventDialog(); break;
    case 'demo-memberships':
      if (role === 'coach') dialog('Cargar tarifas de ejemplo',
        '<p class="full">Añade tarifas ficticias y estados de prueba a las fichas de demostración que estén sin plan.</p>',
        'demo-memberships','Cargar tarifas');
      break;
    case 'request-plan-change': {
      if (role !== 'client' || !canRequestPlanChange({ ...c, accessEnabled: Boolean(session) }) || !data.planOptions?.length) break;
      dialog('Solicitar cambio de plan',
        selectField('targetPlan','Nuevo plan',data.planOptions.map(plan => [plan.id,plan.name + ' · ' + planPrice(plan) + ' · ' + planPeriods[plan.period]])) +
        '<p class="full muted">David revisará tu solicitud. Si la aprueba, el cambio se aplicará al registrar el pago de la renovación.</p>',
        'request-plan-change','Enviar solicitud');
      break;
    }
    case 'plan-change-decision': {
      if (role !== 'coach') break;
      const [id, decision] = value.split('|');
      const member = data.clients.find(item => item.planChange?.id === id && item.planChange.status === 'pending');
      if (!member || !['approved','rejected'].includes(decision)) break;
      const label = decision === 'approved' ? 'Aprobar cambio' : 'Rechazar cambio';
      dialog(label + ' · ' + esc(member.name), '<div class="full">' +
        subscriptionDetails(member.planChange.targetPlan) + '</div>' +
        field('member','', 'type="hidden"', member.id) + field('request','', 'type="hidden"',id) +
        field('decision','', 'type="hidden"',decision), 'plan-change-decision',label);
      break;
    }
    case 'membership-action': {
      if (role !== 'coach') break;
      const [id, decision] = value.split('|');
      const member = data.clients.find(item => item.id === id);
      const plan = member?.subscription;
      if (!plan?.renewalOn) break;
      const title = { paid: 'Registrar pago', grace: 'Dar 5 días de plazo', unpaid: 'Marcar como no pagado' }[decision];
      if (!title) break;
      const copy = {
        paid: 'Se renovará el plan durante otro periodo y se levantará la suspensión por impago si la tenía.',
        grace: 'El cliente podrá seguir entrando durante los cinco días de plazo.',
        unpaid: 'Se cerrará su sesión y quedará inactivo. Su ficha y su historial seguirán guardados.'
      };
      dialog(title + ' · ' + esc(member.name), '<p class="full">' + copy[decision] + '</p>' +
        field('member','', 'type="hidden"',id) + field('decision','', 'type="hidden"',decision) +
        field('renewal','', 'type="hidden"',plan.renewalOn), 'membership-action',title);
      break;
    }
    case 'show-event':
    case 'edit-event':
    case 'toggle-event':
    case 'complete-event':
    case 'export-event': {
      if (role !== 'coach') break;
      const entry = coachAgenda(data).find(item => item.id === value);
      if (entry?.type === 'plan-change') {
        const member = data.clients.find(item => item.id === entry.clientId);
        if (!member?.planChange) break;
        const change = member.planChange;
        dialog('Cambio de plan · ' + esc(member.name),
          '<div class="full"><p>Plan actual: <strong>' + esc(member.subscription?.name || 'Sin plan') +
          '</strong></p><p>Plan solicitado</p>' + subscriptionDetails(change.targetPlan) +
          (change.status === 'pending' ? '<div class="actions">' +
            btn('Aprobar cambio','plan-change-decision','primary',change.id + '|approved') +
            btn('Rechazar cambio','plan-change-decision','',change.id + '|rejected') + '</div>' : planChangePanel(member)) + '</div>',
          'event-details','');
        break;
      }
      if (entry?.type === 'subscription') {
        const member = data.clients.find(item => item.id === entry.clientId);
        if (member) dialog(subscriptionLabel(entry) + ' · ' + esc(member.name),
          '<div class="full">' + subscriptionDetails(member.subscription) + membershipActions(member) + '</div>', 'event-details', '');
        break;
      }
      if (!entry) break;
      if (action === 'show-event') eventDetails(entry);
      if (action === 'edit-event') eventDialog(entry);
      if (action === 'export-event' && !entry.cancelled && !entry.completed) exportAppointment(entry);
      const state = action === 'toggle-event' ? 'cancelled' : action === 'complete-event' ? 'completed' : '';
      if (state && await commit(next => {
        const existing = next.agenda.find(item => item.id === value);
        if (existing) existing[state] = !entry[state];
        else next.agenda.push({ ...entry, [state]: true });
      })) {
        render();
        eventDetails(data.agenda.find(item => item.id === value));
        notify(state === 'completed' ? (entry.completed ? 'Cita reabierta' : 'Cita realizada') :
          (entry.cancelled ? 'Cita reactivada' : 'Cita cancelada'));
      }
      break;
    }
    case 'copy-message': void copyAppointment(); break;
    case 'new-resource': resourceDialog(); break;
    case 'edit-resource': resourceDialog(data.resources.find(item => item.id === value)); break;
    case 'day': {
      day = value;
      render();
      [...app.querySelectorAll('[data-action="day"]')].find(el => el.dataset.value === value)?.focus();
      break;
    }
    case 'new-client': clientDialog(null, role === 'coach' && Boolean(session)); break;
    case 'edit-client': clientDialog(c); break;
    case 'invite-client':
    case 'reset-password':
      if (role === 'coach' && session) {
        const enabling = !c.accessEnabled;
        if (enabling && !(await commit((_, item) => {
          if (!item || item.email !== c.email) throw Error('La ficha cambió. Vuelve a abrirla para invitar al cliente.');
          item.accessEnabled = true;
        }, { retry: true }))) break;
        render();
        if (enabling || action === 'reset-password') await showInvitation(client());
        else invitationDialog(client());
      }
      break;
    case 'revoke-access':
      if (role === 'coach' && session) dialog('Revocar acceso',
        '<p class="full">La cuenta de ' + esc(c.name) + ' perderá acceso. Su ficha y el historial seguirán guardados.</p>',
        'revoke-access', 'Revocar acceso');
      break;
    case 'weekly-review':
      if (role === 'coach') weeklyReviewDialog();
      break;
    case 'review-tomorrow': {
      if (role !== 'coach') break;
      const today = dateKey(new Date());
      const tomorrow = postponeReview(today, 1, today);
      const saved = await commit(next => {
        const owner = next.clients.find(item => item.id === value);
        if (!owner) throw Error('La ficha del cliente ya no está disponible.');
        const entry = reviewForClient(next.agenda, owner) || weeklyReview(next, owner);
        setReviewDate(next, owner, tomorrow, entry?.time || next.weeklyReview?.time || '17:00');
      }, { retry: true });
      if (saved) {
        agendaDate = tomorrow;
        render();
        notify('Revisión programada para mañana.');
      }
      break;
    }
    case 'schedule-reviews':
      if (role === 'coach') scheduleReviewsDialog(value);
      break;
    case 'postpone-review': {
      if (role !== 'coach') break;
      const [id, days] = value.split(':');
      if (!['1','2'].includes(days)) break;
      let nextDate;
      const saved = await commit(next => {
        const entry = reviewAgenda(next).find(item => item.id === id && item.type === 'review' && !item.completed && !item.cancelled);
        const owner = next.clients.find(item => item.id === entry?.clientId);
        if (!entry || owner?.week.status !== 'active') throw Error('Esta revisión ya no puede aplazarse.');
        nextDate = postponeReview(entry.date, Number(days), dateKey(new Date()));
        setReviewDate(next, owner, nextDate, entry.time);
      }, { retry: true });
      if (saved) {
        if (modal.open) modal.close();
        if (view === 'agenda') agendaDate = nextDate;
        render();
        notify('Revisión aplazada al ' + longDate(nextDate));
      }
      break;
    }
    case 'coach-close-week':
      if (role === 'coach' && c && canCoachClose(data, c)) {
        coachCloseWeek = c.id + ':' + c.week.number;
        render();
        app.querySelector('[data-form="approve"]')?.scrollIntoView({ block: 'nearest' });
      }
      break;
    case 'return-week':
      dialog('Pedir corrección', area('reason', '¿Qué debe corregir el cliente?', '', 'required maxlength="1500"'), 'return-week', 'Devolver semana');
      break;
    case 'rm-settings': {
      const current = rmSettings(data.rmSettings);
      dialog('Configurar cálculo de 1RM',
        selectField('formula','Fórmula',Object.entries(rmFormulas),current.formula) +
        field('maxReps','Repeticiones máximas en la fórmula','required type="number" min="1" max="12"',current.maxReps) +
        '<p class="full muted">El cambio se aplica también a las estimaciones del historial.</p>', 'rm-settings');
      break;
    }
    case 'catalog-exercise': {
      const item = catalog().find(entry => entry.id === value);
      dialog(item ? 'Editar ejercicio del catálogo' : 'Nuevo ejercicio del catálogo',
        field('name','Nombre','required maxlength="100"',item?.name) +
        selectField('group','Grupo muscular',muscleGroups.map(group => [group,group]),item?.group || catalogGroup || muscleGroups[0]) +
        selectField('videoId','Vídeo de técnica',[['','Sin vídeo'],...data.resources.filter(resource => resource.type === 'video')
          .map(resource => [resource.id,resource.title])],item?.videoId) +
        area('coachNote','Indicaciones de técnica',item?.coachNote,'maxlength="800"'),
        'catalog-exercise','Guardar ejercicio',item?.id);
      break;
    }
    case 'add-benefit': {
      const list = button.closest('[data-benefits]').querySelector('[data-benefit-list]');
      list.insertAdjacentHTML('beforeend', benefitRow());
      list.lastElementChild.querySelector('input').focus();
      break;
    }
    case 'remove-benefit': {
      const row = button.closest('[data-benefit-row]');
      const previous = row.previousElementSibling || row.nextElementSibling;
      const add = row.closest('[data-benefits]').querySelector('[data-action="add-benefit"]');
      row.remove();
      (previous?.querySelector('input') || add).focus();
      break;
    }
    case 'edit-plan': {
      const plan = data.plans?.find(item => item.id === value);
      dialog(plan ? 'Editar tarifa' : 'Nueva tarifa',
        field('name','Nombre','required maxlength="100"',plan?.name) +
        field('price','Precio (EUR)','type="number" required min="0" max="999999" step="0.01" inputmode="decimal"',plan ? (plan.priceCents / 100).toFixed(2) : '') +
        selectField('period','Periodicidad',Object.entries(planPeriods),plan?.period || 'month') +
        benefitFields(plan?.includes),
        'edit-plan', 'Guardar tarifa', plan?.id);
      break;
    }
    case 'new-template': {
      const template = data.templates?.find(item => item.id === value);
      dialog(template ? 'Renombrar plantilla' : 'Nueva plantilla',
        field('name','Nombre','required maxlength="100"',template?.name), 'new-template','Guardar plantilla',template?.id);
      break;
    }
    case 'open-template':
    case 'close-template':
      editingTemplateId = action === 'open-template' ? value : '';
      templateEditMode = false;
      render();
      window.scrollTo(0,0);
      if (editingTemplateId) app.querySelector('h1')?.focus({ preventScroll: true });
      else [...app.querySelectorAll('.template-card')].find(card => card.dataset.value === value)?.focus();
      break;
    case 'toggle-template-edit':
      templateEditMode = !templateEditMode;
      render();
      app.querySelector('[data-action="toggle-template-edit"]')?.focus();
      break;
    case 'template-exercise': {
      const template = data.templates?.find(item => item.id === editingTemplateId);
      if (!template) break;
      const plan = value !== '' ? template.plans[Number(value)] : null;
      dialog(plan ? 'Editar ejercicio de plantilla' : 'Añadir ejercicio a plantilla',
        exerciseFields(plan, template.plans.at(-1)?.day), 'template-exercise','Guardar ejercicio',value);
      break;
    }
    case 'remove-template-exercise':
      dialog('Quitar ejercicio de la plantilla','<p class="full">Se quitará de esta plantilla.</p>',
        'remove-template-exercise', 'Quitar', value);
      break;
    case 'save-template':
      if (role === 'coach' && c?.week.exercises.length) dialog('Guardar plantilla',
        field('name','Nombre','required maxlength="100"'),'save-template','Guardar');
      break;
    case 'apply-template': {
      const template = data.templates?.find(item => item.id === value);
      if (role !== 'coach' || !template?.plans.length) break;
      const available = data.clients.filter(canAssignTemplate);
      if (!available.length) { notify('No hay clientes con una semana abierta y sin registros.'); break; }
      dialog('Asignar plantilla', field('templateId','', 'type="hidden"', value) +
        selectField('assigned','Cliente',available.map(item => [item.id,item.name])) +
        '<p class="full">La plantilla sustituirá los ejercicios de la semana abierta. Podrás personalizarlos después.</p>',
        'apply-template','Asignar rutina');
      break;
    }
    case 'assign-client-template': {
      if (role !== 'coach' || !canAssignTemplate(c)) break;
      const available = (data.templates || []).filter(template => template.plans.length);
      if (!available.length) { notify('Aún no hay plantillas con ejercicios.'); break; }
      dialog('Asignar plantilla a ' + esc(c.name), field('assigned','', 'type="hidden"', c.id) +
        selectField('templateId','Plantilla', available.map(template => [template.id,template.name])) +
        (c.week.exercises.length ? '<p class="full">La plantilla sustituirá los ejercicios de la semana abierta.</p>' : ''),
        'apply-template','Asignar rutina');
      break;
    }
    case 'load-sample':
      if (role === 'coach' && (authMode === 'demo' || authMode === 'cloudflare')) dialog('Cargar datos ficticios',
        '<p class="full">Añade 20 fichas de prueba sin acceso, sus historiales y cuatro plantillas.</p>', 'load-sample', 'Cargar datos');
      break;
    case 'retry-series':
      for (const [key, save] of unsavedSeries) await saveSeries(key, save);
      break;
    case 'new-exercise': exerciseDialog(); break;
    case 'edit-exercise': exerciseDialog(value); break;
    case 'rest': {
      const exercise = c.week.exercises.find(item => item.id === value);
      if (role === 'client' && c.week.status === 'active' && exercise?.restSeconds) toggleRest(exercise);
      break;
    }
    case 'choose-measurement-metric':
      if (!measurementFields.some(item => item.key === value)) break;
      metricKey = value;
      render();
      app.querySelector('.metric-picker summary')?.focus({ preventScroll: true });
      break;
    case 'more-measurements':
      measurementLimit += 12;
      render();
      break;
    case 'measure': {
      if (role !== 'client' || !c) break;
      const previous = c.measurements.find(item => item.date === value);
      const recordedOn = previous?.date || billingToday();
      dialog(previous ? 'Editar medición' : 'Nueva medición',
        '<div class="full measurement-date"><span>Fecha</span><time datetime="' + esc(recordedOn) + '">' + date(recordedOn) + '</time></div>' +
        field('date','', 'type="hidden"', recordedOn) +
        '<p class="full muted">Puedes dejar en blanco las medidas que no hayas tomado.</p>' +
        measurementFields.map(({key,label,unit,max}) =>
          field(key,label + ' (' + unit + ')','type="number" min="0.1" max="' + max + '" step="any" inputmode="decimal"',previous?.[key])).join(''),
        'measure','Guardar medición',previous?.date);
      break;
    }
    case 'archive':
      dialog('Archivar semana '+c.week.number,'<p class="full">La revisión y los registros quedarán en el historial. La próxima semana mantendrá los ejercicios y empezará con los registros en blanco.</p>','archive','Archivar y continuar');
      break;
  }
});
async function saveSeries(key, edit) {
  const status = () => app.querySelector('[data-save-status]');
  if (status()) status().textContent = 'Guardando…';
  const save = pendingSave.then(() => {
    if (unsavedSeries.get(key) !== edit) return null;
    return persist((_, c) => {
      const exercise = c?.week.exercises.find(item => item.id === edit.exercise);
      if (c?.week.number !== edit.week || c.week.status !== 'active' || !exercise) throw Error('Esa semana ya no admite cambios.');
      if (edit.field === 'comment') exercise.comment = edit.value;
      else {
        const set = exercise.sets[Number(edit.set)];
        set[edit.field] = edit.value;
        if (edit.field !== 'weight' && edit.value !== '' && set.weight === '' && edit.displayedWeight !== '') {
          set.weight = edit.displayedWeight;
        }
        set.done = seriesRecorded(set);
      }
      if (unsavedSeries.size === 1 && !c.week.revisionNote && weekComplete(c.week)) submitWeek(c, 'automatic');
    }, edit.id, true);
  });
  pendingSave = save.catch(() => {});
  const saved = await save;
  if (saved && unsavedSeries.get(key) === edit) unsavedSeries.delete(key);
  if (status()) status().textContent = saved === false ? 'Registro pendiente. Pulsa Reintentar.' :
    unsavedSeries.size ? 'Registros pendientes…' : 'Guardado';
  const retry = app.querySelector('[data-retry-series]');
  if (retry) retry.hidden = !unsavedSeries.size;
  if (saved && client()?.id === edit.id && client().week.submissionMode === 'automatic') {
    stopRest();
    navigate('4');
    notify('Rutina completa enviada a revisión.');
    return;
  }
  if (!saved || !edit.el.isConnected) return;
  const c = client();
  const exercise = c?.week.exercises.find(item => item.id === edit.exercise);
  const toggle = edit.el.closest('.exercise')?.querySelector('.exercise-toggle');
  let folded = false;
  if (exercise && toggle) {
    const indicator = toggle.querySelector('[data-exercise-complete]');
    const complete = exerciseComplete(exercise);
    if (complete && indicator.hidden) {
      folded = compactSidebar() && (document.activeElement !== edit.el || completedDays(c.week).has(exercise.day));
      if (compactSidebar() && !folded) toggle.dataset.foldWhenDone = '';
      else setExerciseExpanded(toggle, false);
    }
    if (!complete) delete toggle.dataset.foldWhenDone;
    indicator.hidden = !complete;
  }
  if (exercise && completedDays(c.week).has(exercise.day)) {
    const exerciseDay = exercise.day;
    render();
    const nextFocus = folded
      ? [...app.querySelectorAll('.exercise-toggle')].find(item => item.dataset.key === exerciseKey(c, exercise))
      : [...app.querySelectorAll('[data-action="day"]')].find(item => item.dataset.value === exerciseDay);
    nextFocus?.focus({ preventScroll: true });
    notify('Día completado.');
    return;
  }
  const row = edit.el.closest('tr');
  if (row && exercise) {
    const set = exercise.sets[Number(edit.set)];
    const rm = estimatedRM(set, data.rmSettings);
    row.querySelector('[data-estimated-rm]').textContent = rm == null ? '—' : number(rm) + ' kg';
    const done = row.querySelector('[data-set-done]');
    done.textContent = set.done ? 'Sí' : '—';
    done.classList.toggle('set-done', set.done);
    const { text, percent } = weeklyProgress(client().week);
    const progress = app.querySelector('.progress');
    app.querySelector('[data-series-progress]').textContent = text;
    app.querySelector('[data-progress-percent]').textContent = percent + '%';
    progress.setAttribute('aria-valuenow', percent);
    progress.firstElementChild.style.width = percent + '%';
  }
}

document.addEventListener('input', async event => {
  const el = event.target;
  if (el.form?.dataset.form) dirtyForms.add(el.form);
  if (el.id === 'search') {
    clientQuery = el.value;
    document.querySelector('#clients').innerHTML = directoryRows(data, coachUi, clientQuery, clientFilter);
  }
  if (el.dataset.exercise && role === 'client' && client().week.status === 'active') {
    if (!el.validity.valid) return;
    const { field, set, exercise } = el.dataset;
    const value = el.value;
    const week = client().week.number;
    const key = JSON.stringify([clientId, week, exercise, set, field]);
    const displayedWeight = el.closest('tr')?.querySelector('[data-field="weight"]')?.value ?? '';
    const edit = { id: clientId, week, field, set, exercise, value, displayedWeight, el };
    unsavedSeries.set(key, edit);
    await saveSeries(key, edit);
  }
});
document.addEventListener('change', event => {
  const field = event.target;
  if (field.form?.dataset.form) dirtyForms.add(field.form);
  if (field.name === 'catalog-group') {
    catalogGroup = field.value;
    render();
    document.querySelector('[name="catalog-group"]')?.focus();
  }
  if (field.name === 'exerciseGroup') {
    const picker = field.form.elements.catalogExercise;
    const value = picker.value;
    const fallback = field.form.elements.originalExercise?.value;
    picker.replaceChildren(...catalogOptions(field.value, fallback || 'Elegir ejercicio').map(([id,name]) => new Option(name,id)));
    if (fallback && ![...picker.options].some(option => option.value === value)) {
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if ([...picker.options].some(option => option.value === value)) picker.value = value;
  }
  if (field.name === 'catalogExercise') {
    const item = catalog().find(entry => entry.id === field.value);
    if (item) {
      field.form.elements.name.value = item.name;
      const original = field.form.elements.originalExercise?.value;
      if (original && item.name === original) {
        field.form.elements.videoId.value = field.form.elements.originalVideo.value;
        field.form.elements.coachNote.value = field.form.elements.originalNote.value;
      } else {
        if (item.coachNote || original) field.form.elements.coachNote.value = item.coachNote || '';
        if (item.videoId || original) field.form.elements.videoId.value = item.videoId || '';
      }
    } else if (field.form.elements.originalExercise) {
      field.form.elements.name.value = field.form.elements.originalExercise.value;
      field.form.elements.videoId.value = field.form.elements.originalVideo.value;
      field.form.elements.coachNote.value = field.form.elements.originalNote.value;
    }
  }
  if (event.target.id === 'video-group') { videoGroup = event.target.value; render(); document.querySelector('#video-group')?.focus(); }
  if (event.target.name?.startsWith('decision-')) {
    const container = event.target.closest('fieldset').querySelector('[data-next-load]');
    const target = container.querySelector('input');
    const changing = event.target.value !== 'keep';
    container.hidden = !changing;
    target.disabled = !changing;
    target.required = changing;
    if (changing) { target.focus(); target.select(); }
  }
  if (event.target.id === 'agenda-filter') {
    agendaFilter = event.target.value;
    refreshAgenda();
  }
  if (event.target.id === 'role' && authMode === 'demo') {
    stopRest();
    role = event.target.value;
    navigate(role === 'coach' ? 'home' : '0');
  }
});
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  if (form.dataset.form === 'password-login' || form.dataset.form === 'password-change') {
    await submitPasswordForm(form);
    return;
  }
  if (form.dataset.form === 'request-email' || form.dataset.form === 'confirm-email') {
    await submitEmailLogin(form);
    return;
  }
  const fields = new FormData(form);
  const benefits = fields.getAll('benefit').map(item => item.trim()).filter(Boolean);
  fields.delete('benefit');
  const videoFile = fields.get('videoFile');
  fields.delete('videoFile');
  const values = Object.fromEntries([...fields].map(([key, value]) => [key, value.trim()]));
  const inviting = values.invite === '1' && role === 'coach' && Boolean(session);
  delete values.invite;
  let nextClientId = clientId;
  const kind = form.dataset.form;
  if (kind === 'event-details' || kind === 'history' || form.dataset.saving) return;
  form.dataset.saving = 'true';
  let uploadedLink;
  if (kind === 'resource' && videoFile?.size) {
    try {
      if (values.type !== 'video') throw Error('Selecciona el tipo Vídeo de técnica.');
      if (videoFile.size > 25 * 1024 * 1024) throw Error('El vídeo supera los 25 MiB.');
      const response = await fetch('/api/videos', {
        method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: videoFile
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      uploadedLink = result.link;
    } catch (error) {
      delete form.dataset.saving;
      notify(error.message || 'No se pudo subir el vídeo.');
      return;
    }
  }
  const saved = await commit((next,c) => {
    switch (kind) {
      case 'rm-settings':
        if (role !== 'coach') throw Error('Solo el entrenador puede configurar el cálculo.');
        next.rmSettings = rmSettings({ formula: values.formula, maxReps: values.maxReps });
        break;
      case 'catalog-exercise': {
        if (role !== 'coach' || !values.name || !muscleGroups.includes(values.group)) throw Error('Indica el nombre y el grupo muscular.');
        const items = next.exerciseCatalog ??= structuredClone(starterExercises);
        const existing = items.find(item => item.id === form.dataset.id);
        const item = { name: values.name, group: values.group, videoId: values.videoId, coachNote: values.coachNote };
        if (existing) Object.assign(existing, item);
        else items.push({ id: uid(), ...item });
        if (catalogGroup) catalogGroup = item.group;
        break;
      }
      case 'edit-plan': {
        if (role !== 'coach') throw Error('Solo el entrenador puede configurar tarifas.');
        if (!values.name || !values.price || !Object.hasOwn(planPeriods, values.period) ||
            benefits.some(item => item.length > 240)) throw Error('Revisa la tarifa y sus prestaciones.');
        const plans = next.plans ??= [];
        const existing = plans.find(plan => plan.id === form.dataset.id);
        const plan = { name: values.name, priceCents: Math.round(Number(values.price) * 100), period: values.period, includes: benefits };
        if (existing) Object.assign(existing, plan);
        else plans.push({ id: uid(), ...plan });
        break;
      }
      case 'new-template': {
        if (role !== 'coach' || !values.name) throw Error('Escribe un nombre para la plantilla.');
        const templates = next.templates ??= [];
        const existing = templates.find(item => item.id === form.dataset.id);
        if (existing) existing.name = values.name;
        else templates.push({ id: uid(), name: values.name, plans: [] });
        editingTemplateId = existing?.id || templates.at(-1).id;
        templateEditMode = true;
        break;
      }
      case 'template-exercise':
      case 'remove-template-exercise': {
        const template = next.templates?.find(item => item.id === editingTemplateId);
        if (role !== 'coach' || !template) throw Error('La plantilla ya no existe.');
        const index = form.dataset.id === '' ? template.plans.length : Number(form.dataset.id);
        if (kind === 'remove-template-exercise') template.plans.splice(index, 1);
        else {
          const plan = exercisePlan(values, template.plans[index]);
          createExercise(plan);
          template.plans[index] = plan;
        }
        break;
      }
      case 'client': {
        const { planId, startedOn, ...profile } = values;
        const chosen = planId ? next.plans?.find(plan => plan.id === planId) : null;
        if (planId && !chosen) throw Error('Elige un plan válido.');
        if (!values.name) throw Error('Escribe el nombre del cliente.');
        if (session && values.email.toLowerCase() === session.email) throw Error('Ese es el correo del administrador. Usa el de la persona a la que quieres dar acceso.');
        const existing = next.clients.find(item => item.id === form.dataset.id);
        if (next.clients.some(item => item.id !== existing?.id && item.email.toLowerCase() === values.email.toLowerCase())) throw Error('Ya existe una ficha con ese correo.');
        if (existing) {
          Object.assign(existing, profile);
          if (!chosen) delete existing.subscription;
          else if (existing.subscription?.id !== chosen.id || existing.subscription.startedOn !== startedOn) {
            const previous = existing.subscription?.id === chosen.id ? existing.subscription : null;
            existing.subscription = startMembership(previous || chosen, startedOn);
            if (previous?.paymentStatus === 'unpaid') existing.subscription.paymentStatus = 'unpaid';
          }
          nextClientId = existing.id;
          break;
        }
        const week = freshWeek(c?.week.number);
        nextClientId = uid();
        next.clients.push({id:nextClientId,createdOn:dateKey(new Date()),...profile,...(chosen ? { subscription: startMembership(chosen, startedOn || billingToday()) } : {}),week,history:[],measurements:[],nutrition:'',...(inviting ? {accessEnabled:true} : {})});
        break;
      }
      case 'exercise': {
        if (role !== 'coach' || c.week.status !== 'active') throw Error('La rutina de esta semana está cerrada.');
        if (![values.day, values.name, values.setCount, values.targetReps].every(Boolean)) throw Error('Completa los datos del ejercicio.');
        const index = c.week.exercises.findIndex(item => item.id === form.dataset.id);
        const existing = c.week.exercises[index];
        const picked = existing ? catalog().find(item => item.id === values.catalogExercise) : null;
        const plan = exercisePlan(existing ? { ...values, name: picked?.name ?? existing.name } : values, existing);
        if (existing && !picked) Object.assign(plan, { exerciseId: existing.exerciseId ?? '', muscleGroup: existing.muscleGroup ?? '' });
        if (existing) c.week.exercises[index] = updateExercise(existing, plan);
        else c.week.exercises.push(createExercise(plan));
        break;
      }
      case 'client-profile':
        if (role !== 'client' || !session || !c || !values.firstName || !values.lastName) throw Error('Indica tu nombre y apellidos.');
        Object.assign(c, { firstName: values.firstName, lastName: values.lastName, name: values.firstName + ' ' + values.lastName });
        break;
      case 'admin-profile':
        if (role !== 'coach' || !session || !values.firstName || !values.lastName) throw Error('Indica tu nombre y apellidos.');
        next.adminProfile = { firstName: values.firstName, lastName: values.lastName };
        break;
      case 'demo-memberships': {
        if (role !== 'coach') throw Error('Solo el entrenador puede cargar tarifas.');
        const sample = demoMemberships();
        next.plans ??= [];
        next.plans.push(...sample.plans.filter(plan => !next.plans.some(item => item.id === plan.id)));
        for (const [id, plan] of sample.assignments) {
          const member = next.clients.find(item => item.id === id);
          if (member && !member.subscription) member.subscription = plan;
        }
        break;
      }
      case 'request-plan-change':
        if (role !== 'client' || !c || !canRequestPlanChange({ ...c, accessEnabled: Boolean(session) })) throw Error('La solicitud solo está disponible cerca de la renovación.');
        next.planChangeRequest = values.targetPlan;
        break;
      case 'plan-change-decision':
        if (role !== 'coach') throw Error('Solo el entrenador puede decidir el cambio.');
        next.planChangeDecision = { clientId: values.member, id: values.request, status: values.decision };
        break;
      case 'membership-action': {
        if (role !== 'coach') throw Error('Solo el entrenador puede gestionar la suscripción.');
        const member = next.clients.find(item => item.id === values.member);
        if (!member?.subscription || member.subscription.renewalOn !== values.renewal) throw Error('La renovación cambió. Vuelve a abrir la ficha.');
        const change = member.planChange;
        if (values.decision === 'paid' && change?.status === 'pending') {
          throw Error('Aprueba o rechaza primero la solicitud de cambio de plan.');
        }
        if (values.decision === 'paid' && change?.status === 'approved') {
          const today = billingToday();
          member.subscription = startMembership(change.targetPlan, today > change.renewalOn ? today : change.renewalOn);
        } else member.subscription = updateMembership(member.subscription, values.decision);
        break;
      }
      case 'weekly-review':
        if (role !== 'coach') throw Error('Solo el entrenador puede configurar el horario.');
        next.weeklyReview = values.weekday === '' ? null : {
          weekday: Number(values.weekday), time: values.time, anchorDate: dateKey(new Date())
        };
        break;
      case 'schedule-reviews': {
        if (role !== 'coach') throw Error('Solo el entrenador puede programar revisiones.');
        const member = next.clients.find(item => item.id === values.owner);
        if (!member) throw Error('Selecciona un cliente.');
        setReviewDate(next, member, values.date, values.time);
        break;
      }
      case 'event': {
        if (role !== 'coach') throw Error('Solo el entrenador puede editar la agenda.');
        const index = next.agenda.findIndex(item => item.id === form.dataset.id);
        const current = reviewAgenda(next).find(item => item.id === form.dataset.id);
        const entry = {
          ...current, ...values, id: current?.id || uid(),
          link: webLink(values.link), duration: Number(values.duration), reminder: Number(values.reminder),
          reviewWeek: values.type === 'review' ? next.clients.find(item => item.id === values.clientId)?.week.number : null,
          updatedAt: new Date().toISOString()
        };
        if (index === -1) next.agenda.push(entry);
        else next.agenda[index] = entry;
        break;
      }
      case 'resource': {
        if (role !== 'coach') throw Error('Solo el entrenador puede editar los recursos.');
        if (!values.title) throw Error('Escribe un título.');
        const index = next.resources.findIndex(item => item.id === form.dataset.id);
        const previous = next.resources[index];
        const link = uploadedLink || webLink(values.link) ||
          (values.type === 'video' && previous?.link?.startsWith('/api/videos/') ? previous.link : '');
        if (!link) throw Error('Añade un enlace válido o sube un vídeo.');
        const item = { ...values, id: previous?.id || uid(), link };
        if (index === -1) next.resources.push(item);
        else next.resources[index] = item;
        break;
      }
      case 'measure': {
        if (role !== 'client' || !c) throw Error('Solo el cliente puede registrar sus medidas.');
        const when = form.dataset.id || billingToday();
        if (!form.dataset.id && values.date !== when) throw Error('Ha cambiado el día. Abre otra vez el formulario de mediciones.');
        const recorded = Object.fromEntries(measurementFields.filter(({key}) => values[key] !== '')
          .map(({key}) => [key,Number(values[key])]));
        if (!Object.keys(recorded).length) throw Error('Introduce al menos una medida.');
        const previous = c.measurements.find(item => item.date === when);
        const entry = { ...(form.dataset.id ? {} : previous), date: when, ...recorded };
        c.measurements = c.measurements.filter(item => item.date !== when).concat(entry);
        break;
      }
      case 'nutrition': c.nutrition = values.nutrition; break;
      case 'load-sample': {
        if (role !== 'coach') throw Error('Solo el entrenador puede cargar datos.');
        const sample = demoContent();
        for (const key of ['clients','resources','templates']) {
          next[key] ??= [];
          const ids = new Set(next[key].map(item => item.id));
          next[key].push(...sample[key].filter(item => !ids.has(item.id)));
        }
        nextClientId ||= next.clients[0]?.id;
        break;
      }
      case 'save-template':
        if (role !== 'coach' || !values.name || !c?.week.exercises.length) throw Error('Indica un nombre y añade ejercicios a la rutina.');
        (next.templates ??= []).push({ id: uid(), name: values.name, plans: templatePlans(c.week.exercises) });
        break;
      case 'apply-template': {
        const member = next.clients.find(item => item.id === values.assigned);
        const template = next.templates?.find(item => item.id === values.templateId);
        if (role !== 'coach' || !template?.plans.length || !canAssignTemplate(member)) throw Error('La semana ya tiene registros o está cerrada.');
        member.week.exercises = template.plans.map(createExercise);
        nextClientId = member.id;
        break;
      }
      case 'submit':
        if (unsavedSeries.size) throw Error('Hay series pendientes. Reintenta el guardado antes de enviar la semana.');
        c.week.wellbeing = {energy:Number(values.energy),sleep:Number(values.sleep),adherence:routineProgress(c.week).percent,notes:values.notes};
        submitWeek(c);
        if (authMode === 'demo') c.week = sealManualWeek(c.week);
        break;
      case 'approve':
        completeReviewEvents(next, c);
        finishReview(c, values.feedback, new Map(c.week.exercises.map(e =>
          [e.id, { action: values['decision-' + e.id], target: values['target-' + e.id] }])),
          { closeActive: role === 'coach' && coachCloseWeek === c.id + ':' + c.week.number && canCoachClose(data, c) });
        coachCloseWeek = '';
        break;
      case 'return-week': returnWeek(c,values.reason); break;
      case 'revoke-access': c.accessEnabled = false; break;
      case 'archive': completeReviewEvents(next, c); archiveWeek(c); break;
    }
  });
  delete form.dataset.saving;
  if (!saved) return;
  if (kind === 'submit') stopRest();
  if (modal.open) modal.close();
  clientId = nextClientId;
  if (kind === 'client') navigate('profile');
  else if (kind === 'apply-template' || kind === 'approve') navigate('0');
  else {
    if (kind === 'exercise') day = values.day;
    if (kind === 'event' || kind === 'schedule-reviews') agendaDate = values.date;
    render();
  }
  notify(kind === 'client' && inviting ? 'Cliente invitado' : { 'request-plan-change':'Solicitud enviada a David', 'plan-change-decision':'Decisión guardada', 'client-profile':'Perfil actualizado', 'admin-profile':'Perfil actualizado', 'demo-memberships':'Tarifas de ejemplo cargadas', 'membership-action':'Suscripción actualizada', 'catalog-exercise':'Ejercicio guardado en el catálogo', 'rm-settings':'Configuración guardada', 'edit-plan':'Tarifa guardada', 'new-template':'Plantilla guardada', 'template-exercise':'Ejercicio guardado', 'remove-template-exercise':'Ejercicio quitado', client:'Ficha guardada',exercise:'Rutina guardada',measure:'Medición guardada',nutrition:'Pautas guardadas',submit:'Semana enviada',approve:'Revisión archivada. La siguiente semana está abierta.', 'load-sample':'Datos ficticios cargados', 'save-template':'Plantilla guardada', 'apply-template':'Rutina asignada','return-week':'Semana devuelta para corregir',archive:'Semana archivada. La siguiente ya está abierta.',event:'Cita guardada', 'weekly-review':'Horario semanal guardado', 'schedule-reviews':'Fecha de revisión guardada',resource:'Recurso guardado','revoke-access':'Acceso revocado'}[kind]);
  if (kind === 'client' && inviting) await showInvitation(client());
});

function completeReviewEvents(state, client) {
  const recurring = weeklyReview(state, client);
  if (recurring) state.agenda.push({ ...recurring, completed: true });
  for (const item of state.agenda) {
    if (item.type === 'review' && item.clientId === client.id && !item.cancelled && !item.completed &&
        (item.reviewWeek == null || item.reviewWeek === client.week.number)) item.completed = true;
  }
}

function noticeStorageKey() {
  return key + '-read-agenda-' + session.email;
}
function readNoticeKeys() {
  try {
    const saved = JSON.parse(localStorage.getItem(noticeStorageKey()));
    return Array.isArray(saved) ? saved : [];
  } catch { return []; }
}
const noticeKey = item => JSON.stringify([item.id, item.date, item.time, item.updatedAt, item.unpaid]);
function currentNotices() {
  const items = role === 'coach' ? [...subscriptionEvents(data.clients).filter(item => item.date <= billingToday()),
    ...planChangeEvents(data.clients).filter(item => !item.completed)] : (liveAgenda ?? data.agenda);
  return [...items].sort((a,b) => (a.date + a.time).localeCompare(b.date + b.time));
}
function noticeCenter() {
  const items = currentNotices();
  const read = new Set(readNoticeKeys());
  const unread = items.filter(item => !read.has(noticeKey(item))).length;
  return '<details class="notice-menu"' + (noticesOpen ? ' open' : '') + '><summary title="Notificaciones" aria-label="Notificaciones' +
    (unread ? ', ' + unread + ' sin leer' : '') + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M5 17h14l-2-3V9a5 5 0 0 0-10 0v5l-2 3zm5 3a2 2 0 0 0 4 0"/></svg>' +
    (unread ? '<span class="notice-badge" aria-hidden="true">' + unread + '</span>' : '') +
    '</summary><section class="notice-panel" aria-label="Avisos de agenda"><div class="card-head"><h2>Notificaciones</h2>' +
    (unread ? btn('Marcar leídas','read-notices') : '') + '</div>' +
    (items.map(item => '<article class="notice-item"><strong>' + (item.type === 'subscription' || item.type === 'plan-change' ? esc((item.type === 'plan-change' ? 'Cambio de plan solicitado' : subscriptionLabel(item)) + ' · ' + (data.clients.find(client => client.id === item.clientId)?.name || 'Cliente')) :
      item.type === 'review' ? 'Revisión programada' : 'Llamada programada') +
      '</strong><p>' + longDate(item.date) + (item.time ? ' · ' + esc(item.time) : '') + '</p>' +
      (item.type === 'subscription' || item.type === 'plan-change' ? btn(item.type === 'plan-change' ? 'Revisar solicitud' : 'Revisar suscripción','show-event','',item.id) : '') +
      (item.type === 'call' && item.link ? external('Abrir llamada', item.link) : '') +
      '</article>').join('') || '<p class="muted">' + (role === 'coach' ? 'No tienes avisos de suscripciones ni cambios de plan.' : 'No tienes citas ni revisiones pendientes.') + '</p>') + '</section></details>';
}
function refreshNotices() {
  const center = app.querySelector('[data-notice-center]');
  if (!center) return;
  noticesOpen = center.querySelector('details').open;
  const content = noticeCenter();
  if (center.dataset.noticeMarkup !== content) {
    const keepFocus = center.contains(document.activeElement);
    center.innerHTML = content;
    center.dataset.noticeMarkup = content;
    if (keepFocus) center.querySelector('summary').focus();
  }
}
async function refreshLive() {
  if (!session || document.hidden || liveRefresh || stateWrites || session.passwordChange) return;
  if (role === 'coach') refreshNotices();
  liveRefresh = true;
  const before = revision;
  try {
    const response = await fetch('/api/session?since=' + before, { cache: 'no-store', signal: AbortSignal.timeout(4500) });
    if (response.status === 204 || !response.ok || revision !== before || stateWrites) return;
    const result = await response.json();
    if (revision !== before || stateWrites) return;
    if (!result.user || result.passwordChange) { location.reload(); return; }
    if (!result.data) return;
    const active = document.activeElement;
    if (modal.open || app.querySelector('.account-menu[open], .nav-group[open]') && compactSidebar() ||
        active?.matches('input, textarea, select, [contenteditable="true"]') ||
        [...app.querySelectorAll('form[data-form]')].some(form => dirtyForms.has(form))) {
      if (role === 'client') { liveAgenda = result.data.agenda; refreshNotices(); }
      return;
    }
    noticesOpen = Boolean(app.querySelector('.notice-menu[open]'));
    const control = app.contains(active) && active?.matches('button[data-action]') ? active.dataset : null;
    data = result.data;
    revision = result.revision;
    liveAgenda = undefined;
    render();
    if (control) [...app.querySelectorAll('button[data-action]')].find(button =>
      button.dataset.action === control.action && button.dataset.value === control.value &&
      button.dataset.key === control.key)?.focus({ preventScroll: true });
  } catch {
    // Conserva los datos y vuelve a comprobarlos en el siguiente intervalo.
  } finally { liveRefresh = false; }
}

function accessScreen(title, message, action = '') {
  app.innerHTML = '<main class="access-screen"><section class="access-card" aria-labelledby="access-title">' +
    '<img class="access-mark" src="./icon-192.png" alt="David Llanos Coaching" width="76" height="76">' +
    '<h1 id="access-title" tabindex="-1">' + title + '</h1><p class="access-description">' + message + '</p>' + action +
    '</section><footer class="access-footer"><a href="./privacidad.html">Política de privacidad</a>' +
    '<a href="./terminos.html">Términos de uso</a></footer></main>';
}

function showLogin(message = 'Accede a tu rutina, tus revisiones y el seguimiento con tu entrenador.') {
  accessScreen('Inicia sesión', message, '<div class="access-actions">' +
    (googleLoginEnabled ? '<a class="btn access-google" href="/api/auth/google"><img src="./google-g.png" width="20" height="20" alt="">Continuar con Google</a>' : '') +
    btn('<span class="access-envelope" aria-hidden="true"></span>Continuar con email', 'email-login', 'access-email') +
    '</div><p class="access-invite">Usa el correo al que te invitó tu entrenador.</p>');
}

function showEmailLogin() {
  const back = btn('Volver a las opciones de acceso', 'login-options', 'access-back');
  accessScreen('Entra con tu correo', 'Usa el correo y la contraseña que te dio tu entrenador.',
    '<form class="email-login-form" data-form="password-login"><label>Correo electrónico' +
    '<input name="email" required type="email" maxlength="254" autocomplete="username" inputmode="email" autocapitalize="none" placeholder="tu@correo.com"></label>' +
    '<label>Contraseña<input name="password" required type="password" maxlength="128" autocomplete="current-password"></label>' +
    '<p class="access-feedback" role="status"></p><button class="btn access-commit">Entrar</button></form>' +
    (emailLoginEnabled ? btn('Prefiero recibir un enlace por correo', 'email-link', 'access-back') : '') + back);
  app.querySelector('#access-title').focus({ preventScroll: true });
}

function showPasswordChange() {
  accessScreen('Crea tu contraseña', 'Entraste con una contraseña temporal. Elige la tuya para continuar (mínimo 10 caracteres).',
    '<form class="email-login-form" data-form="password-change">' +
    '<label>Nueva contraseña<input name="password" required type="password" minlength="10" maxlength="128" autocomplete="new-password"></label>' +
    '<label>Repite la contraseña<input name="repeat" required type="password" minlength="10" maxlength="128" autocomplete="new-password"></label>' +
    '<p class="access-feedback" role="status"></p><button class="btn access-commit">Guardar y entrar</button></form>' +
    btn('Salir', 'sign-out', 'access-back'));
  app.querySelector('#access-title').focus({ preventScroll: true });
}

async function submitPasswordForm(form) {
  const button = form.querySelector('button[type="submit"], button:not([type])');
  const feedback = form.querySelector('[role="status"]');
  if (button.disabled) return;
  const values = Object.fromEntries(new FormData(form));
  const changing = form.dataset.form === 'password-change';
  if (changing && values.password !== values.repeat) {
    feedback.textContent = 'Las contraseñas no coinciden.';
    return;
  }
  button.disabled = true;
  try {
    const response = await fetch(changing ? '/api/auth/password/change' : '/api/auth/password', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify(changing ? { current: values.current, password: values.password } : { email: values.email, password: values.password })
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    if (changing && modal.contains(form)) {
      modal.close();
      notify('Contraseña actualizada.');
      return;
    }
    location.reload();
  } catch (error) {
    feedback.textContent = error.message || 'No se pudo completar el acceso. Vuelve a intentarlo.';
    button.disabled = false;
  }
}

function showEmailLinkRequest() {
  const back = btn('Volver a las opciones de acceso', 'login-options', 'access-back');
  if (!emailLoginEnabled) {
    accessScreen('Recibe un enlace', 'El envío de enlaces por correo todavía no está habilitado.', back);
  } else {
    accessScreen('Continúa con email', 'Te enviaremos un enlace si tu correo tiene acceso.', 
      '<form class="email-login-form" data-form="request-email"><label>Correo electrónico' +
      '<input name="email" required type="email" maxlength="254" autocomplete="email" inputmode="email" autocapitalize="none" placeholder="tu@correo.com"></label>' +
      '<p class="access-feedback" role="status"></p><button class="btn access-commit">Enviar enlace</button></form>' + back);
  }
  app.querySelector('#access-title').focus({ preventScroll: true });
}

function showEmailConfirmation() {
  accessScreen('Confirma tu acceso', 'Pulsa entrar para usar el enlace que recibiste en tu correo.',
    '<form class="email-login-form" data-form="confirm-email"><p class="access-feedback" role="status"></p>' +
    '<button class="btn access-commit">Entrar</button></form>' + btn('Volver a las opciones de acceso', 'login-options', 'access-back'));
}

async function submitEmailLogin(form) {
  const button = form.querySelector('button');
  const feedback = form.querySelector('[role="status"]');
  if (button.disabled) return;
  button.disabled = true;
  const confirm = form.dataset.form === 'confirm-email';
  const path = confirm ? '/api/auth/email/confirm' : '/api/auth/email';
  const payload = confirm ? { token: emailLoginToken } : { email: new FormData(form).get('email') };
  try {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(10_000) });
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    if (confirm) {
      emailLoginToken = '';
      location.reload();
    } else {
      accessScreen('Revisa tu correo', 'Si el correo tiene acceso, recibirás un enlace válido durante 15 minutos.',
        btn('Volver a las opciones de acceso', 'login-options', 'access-back'));
      app.querySelector('#access-title').focus({ preventScroll: true });
    }
  } catch (error) {
    feedback.textContent = error.message || 'No se pudo completar el acceso. Vuelve a intentarlo.';
    button.disabled = false;
  }
}

async function start() {
  const modeKey = key + '-auth-mode';
  try {
    const response = await fetch('/api/session', { cache: 'no-store', signal: AbortSignal.timeout(8_000) });
    if (response.status === 404 && !['google', 'cloudflare'].includes(localStorage.getItem(modeKey))) {
      authMode = 'demo';
      render();
      return;
    }
    if (!response.ok) throw Error('No se pudo consultar la sesión.');
    const result = await response.json();
    authMode = result.mode;
    if (['google', 'cloudflare'].includes(authMode)) {
      localStorage.setItem(modeKey, authMode);
      emailLoginEnabled = result.emailLogin === true;
      googleLoginEnabled = result.googleLogin !== false;
      session = result.user || null;
      const linkToken = new URLSearchParams(location.hash.slice(1)).get('acceso-email');
      if (linkToken) {
        history.replaceState(null, '', location.pathname + location.search);
        if (emailLoginEnabled && /^[A-Za-z0-9_-]{43}$/.test(linkToken)) {
          emailLoginToken = linkToken;
          showEmailConfirmation();
          return;
        }
      }
      if (!session) {
        const outcome = new URL(location.href).searchParams.get('access');
        const message = {
          invite: 'Esta cuenta no tiene acceso. Entra con el correo al que te invitó el entrenador.',
          failed: 'No se pudo verificar la sesión con Google. Prueba otra vez.',
          cancelled: 'El inicio de sesión no se completó.'
        }[outcome];
        if (outcome) history.replaceState(null, '', location.pathname);
        showLogin(message);
        return;
      }
      if (result.passwordChange) {
        showPasswordChange();
        return;
      }
      data = result.data;
      revision = result.revision;
      role = session.role;
      clientId = session.clientId || data.clients[0]?.id;
      view = role === 'coach' ? 'home' : '0';
    } else {
      authMode = 'demo';
      localStorage.setItem(modeKey, 'demo');
    }
    render();
  } catch {
    if (!navigator.onLine && localStorage.getItem(modeKey) === 'demo') {
      authMode = 'demo';
      render();
      return;
    }
    accessScreen('No se pudo conectar', 'Recarga la página para conectar con el servidor.',
      '<a class="btn access-commit" href="/">Volver a intentar</a>');
  }
}
void start();
setInterval(refreshLive, 5000);
document.addEventListener('visibilitychange', refreshLive);
window.addEventListener('focus', refreshLive);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
