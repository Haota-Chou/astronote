"use strict";

// Native UI methods receive the view as this. Standalone application actions
// take it as their first argument. Both stay overridable on each instance.
function installViewMethods(Type, groups, actions = {}) {
  function define(name, value) {
    if (Object.hasOwn(Type.prototype, name)) throw new Error("Duplicate method: " + name);
    Object.defineProperty(Type.prototype, name, { value, configurable: true, writable: true });
  }
  for (const group of groups) {
    for (const [name, value] of Object.entries(group)) define(name, value);
  }
  for (const [name, action] of Object.entries(actions)) {
    const method = { [name](...args) { return action(this, ...args); } };
    define(name, method[name]);
  }
}

module.exports = { installViewMethods };
