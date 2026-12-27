"use strict";


// UI methods retain the host view as their receiver, like native class methods.
function installViewMethods(Type, groups) {
  for (const group of groups) {
    for (const [name, value] of Object.entries(group)) {
      if (Object.hasOwn(Type.prototype, name)) throw new Error("Duplicate method: " + name);
      Object.defineProperty(Type.prototype, name, { value, configurable: true, writable: true });
    }
  }
}

module.exports = { installViewMethods };
