export function stateChanges(before, after, path = [], changes = []) {
  if (Object.is(before, after)) return changes;
  if (Array.isArray(before) && Array.isArray(after)) {
    if (path.at(-1) === 'history' && after.length === before.length + 1 &&
        after.slice(1).every((item, index) => JSON.stringify(item) === JSON.stringify(before[index]))) {
      changes.push({ path, prepend: after[0] });
    } else if (after.length >= before.length) {
      after.forEach((value, index) => stateChanges(before[index], value, [...path, index], changes));
    } else {
      changes.push({ path, value: after });
    }
  } else if (before && after && typeof before === 'object' && typeof after === 'object' &&
      !Array.isArray(before) && !Array.isArray(after) &&
      Object.keys(before).every(key => Object.hasOwn(after, key))) {
    for (const [key, value] of Object.entries(after)) stateChanges(before[key], value, [...path, key], changes);
  } else {
    changes.push({ path, value: after });
  }
  return changes;
}

export function applyStateChanges(before, changes) {
  if (!Array.isArray(changes) || changes.length > 2000) throw Error('Cambios no válidos.');
  const result = structuredClone(before);
  for (const change of changes) {
    const { path } = change ?? {};
    if (!Array.isArray(path) || path.length < 1 || path.length > 12 ||
        !['clients', 'agenda', 'resources', 'templates', 'plans', 'rmSettings', 'exerciseCatalog', 'weeklyReview', 'adminProfile', 'planChangeRequest', 'planChangeDecision'].includes(path[0])) throw Error('Ruta de cambio no válida.');
    let node = result;
    for (const [index, key] of path.entries()) {
      if (!node || typeof node !== 'object' ||
          (Array.isArray(node) ? !Number.isInteger(key) || key < 0 || key > node.length :
            typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key))) {
        throw Error('Campo de cambio no válido.');
      }
      if (index < path.length - 1) {
        if (!Object.hasOwn(node, key)) throw Error('El registro ya no existe.');
        node = node[key];
      } else if (Object.hasOwn(change, 'prepend') && key === 'history' && Array.isArray(node[key])) {
        node[key].unshift(change.prepend);
      } else if (Object.hasOwn(change, 'value')) {
        node[key] = change.value;
      } else {
        throw Error('Valor de cambio no válido.');
      }
    }
  }
  return result;
}
