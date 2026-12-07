const madridDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit'
});
const monthsByPeriod = { month: 1, quarter: 3, year: 12 };

export const billingToday = (now = new Date()) => madridDate.format(now);
export function validBillingDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function addBillingDays(value, days) {
  const date = new Date(value + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
export function nextBillingDate(start, period, preferredDay = Number(start.slice(8, 10))) {
  if (period === 'once') return '';
  if (period === 'week') return addBillingDays(start, 7);
  const date = new Date(start + 'T12:00:00Z');
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + monthsByPeriod[period]);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(preferredDay, last));
  return date.toISOString().slice(0, 10);
}
export function startMembership(plan, start) {
  if (!validBillingDate(start)) throw Error('Indica una fecha de alta válida.');
  return { ...plan, startedOn: start, renewalOn: nextBillingDate(start, plan.period), graceUntil: '', paymentStatus: 'paid' };
}

export function membershipStatus(plan, today = billingToday()) {
  if (!plan) return 'none';
  if (plan.paymentStatus === 'unpaid') return 'unpaid';
  if (!plan.renewalOn || today <= plan.renewalOn) return 'current';
  return plan.graceUntil && today < plan.graceUntil ? 'grace' : 'expired';
}

export function clientIsActive(client, today = billingToday()) {
  return client.accessEnabled === true && !['unpaid', 'expired'].includes(membershipStatus(client.subscription, today));
}

export function updateMembership(plan, action, today = billingToday()) {
  if (!plan?.renewalOn) throw Error('Este plan no tiene una fecha de renovación.');
  if (action === 'grace') {
    if (plan.paymentStatus === 'unpaid') throw Error('Registra el pago para reactivar este plan.');
    if (plan.graceUntil) throw Error('Este vencimiento ya tiene un plazo adicional.');
    const firstGraceDay = addBillingDays(plan.renewalOn, 1);
    return { ...plan, graceUntil: addBillingDays(today > firstGraceDay ? today : firstGraceDay, 5) };
  }
  if (action === 'unpaid') return { ...plan, graceUntil: '', paymentStatus: 'unpaid' };
  if (action === 'paid') {
    const start = today > plan.renewalOn ? today : plan.renewalOn;
    return { ...plan, renewalOn: nextBillingDate(start, plan.period, Number((today > plan.renewalOn ? today : plan.startedOn).slice(8,10))),
      graceUntil: '', paymentStatus: 'paid' };
  }
  throw Error('Acción de suscripción no válida.');
}

export function subscriptionEvents(clients) {
  return clients.filter(client => client.subscription?.renewalOn).flatMap(client => {
    const plan = client.subscription;
    const renewal = {
      id: 'renewal-' + client.id + '-' + plan.renewalOn, clientId: client.id,
      type: 'subscription', date: plan.renewalOn, time: '', unpaid: plan.paymentStatus === 'unpaid'
    };
    return plan.graceUntil ? [renewal, { ...renewal, id: renewal.id + '-grace', date: plan.graceUntil, grace: true }] : [renewal];
  });
}

export function canRequestPlanChange(client, today = billingToday()) {
  const renewal = client?.subscription?.renewalOn;
  return Boolean(renewal && clientIsActive(client, today) && today >= addBillingDays(renewal, -7) &&
    today <= renewal && !['pending','approved'].includes(client.planChange?.status));
}

export function planChangeEvents(clients) {
  return clients.flatMap(client => {
    const change = client.planChange;
    if (!change) return [];
    return [{
      id: change.id, clientId: client.id, type: 'plan-change', date: change.reviewOn, time: '',
      completed: change.status !== 'pending'
    }];
  });
}
