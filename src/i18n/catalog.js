"use strict";

// Four labels are needed to recognize older conversations in every language.
// All other strings wait until this locale is selected or inspected.
function catalog(labels, build) {
  let table;
  return {
    labels,
    load() {
      if (!table) table = Object.assign(build(), labels);
      return table;
    }
  };
}

module.exports = { catalog };
