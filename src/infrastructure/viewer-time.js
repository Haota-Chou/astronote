"use strict";

function within(signal, ms, task) {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const stop = () => finish(null);
    const timer = setTimeout(stop, ms);
    function finish(result) {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      resolve(result);
    }
    signal.addEventListener("abort", stop, { once: true });
    try { Promise.resolve(task()).then(finish, stop); } catch (_) { stop(); }
  });
}

function delay(signal, duration) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const id = setTimeout(finish, duration);
    function finish() {
      clearTimeout(id);
      signal.removeEventListener("abort", finish);
      resolve(!signal.aborted);
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

module.exports = { within,delay };
