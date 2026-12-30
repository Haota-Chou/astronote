"use strict";

// Settings are already JSON-shaped. Copy the mutable containers, sharing
// immutable strings (including Markdown and inline images). Keep an independent
// witness: saveData is supplied by the host and may mutate its argument.
const nonPlain = Symbol("custom JSON");
function copy(value, depth = 0) {
  if (value == null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "object" || depth > 40 || typeof value.toJSON === "function") throw nonPlain;
  if (Array.isArray(value)) {
    const array = [];
    for (let i = 0; i < value.length; i++) array.push(copy(value[i] ?? null, depth + 1));
    return array;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto && Object.getPrototypeOf(proto)) throw nonPlain;
  const output = {};
  for (const name of Object.keys(value)) {
    if (name === "__proto__") throw nonPlain;
    const child = value[name];
    if (child !== undefined) output[name] = copy(child, depth + 1);
  }
  return output;
}

function sameData(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
  } else {
    if (Array.isArray(b)) return false;
    const keys = Object.keys(a), actual = Object.keys(b);
    if (keys.length !== actual.length) return false;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key !== actual[i] || !sameData(a[key], b[key])) return false;
    }
  }
  return true;
}

function settingsSnapshot(settings) {
  try {
    const expected = copy(settings);
    return { payload: copy(expected), matches: data => sameData(expected, data) };
  } catch (error) {
    if (error !== nonPlain) throw error;
    // Preserve the existing JSON semantics for custom serializers, unusual
    // keys and deeper imports. Never trim data to qualify for the fast path.
    const text = JSON.stringify(settings);
    return { payload: JSON.parse(text), matches: data => JSON.stringify(data) === text };
  }
}

module.exports = { settingsSnapshot };
