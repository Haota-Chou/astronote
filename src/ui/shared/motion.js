"use strict";

// One scalar describes a surface on its path. Zero is fully open, one is
// folded. Reversing samples the eased position, not the elapsed wall time.
const running = new Map();
// Use one gentle launch and a settled landing in each direction. WAAPI
// applies timing on the compositor, including on a partially reversed path.
const reveal = "cubic-bezier(.24,.51,.25,1)";
const settle = "cubic-bezier(.33,.09,.36,1)";
const samples = 16;

function motionEnabled(el) {
  const doc = el?.ownerDocument;
  return Boolean(el?.isConnected && el.animate && doc?.defaultView && !doc.hidden &&
    !doc.defaultView.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function windowPath(rect, trigger, bounds) {
  if (!trigger || trigger.width <= 0 || trigger.height <= 0 || !rect.width || !rect.height) {
    return { x: 0, y: 8, scale: 0.95, open: 215, close: 155 };
  }
  const cx = trigger.left + trigger.width / 2, cy = trigger.top + trigger.height / 2;
  let scale = Math.min(0.32, Math.max(0.12, 88 / Math.max(rect.width, rect.height)));
  if (bounds) {
    // The last frame is centred on a small toolbar button near the edge.
    const dx = Math.min(cx - bounds.left, bounds.right - cx);
    const dy = Math.min(cy - bounds.top, bounds.bottom - cy);
    // A source can scroll out of view while a response is streaming.
    if (dx <= 0 || dy <= 0) return { x: 0, y: 0, scale: 0.95, open: 215, close: 155 };
    scale = Math.min(scale, 2 * dx / rect.width, 2 * dy / rect.height);
  }
  return {
    x: cx - (rect.left + rect.width / 2),
    y: cy - (rect.top + rect.height / 2),
    scale,
    open: 295, close: 218, easing: "cubic-bezier(.25,.38,.27,1)"
  };
}

function menuPath(above) {
  return { x: 0, y: above ? 3 : -3, scale: 0.935, open: 205, close: 148 };
}

function selectionPath(placement) {
  const x = placement === "side-right" ? -3 : placement === "side-left" ? 3 : 0;
  const y = placement === "top" ? 3 : placement === "bottom" ? -3 : 0;
  return { x, y, scale: 0.95, open: 185, close: 135 };
}

function dismissSurface(el, path, immediate, after) {
  const fold = stopMotion(el);
  const remove = () => {
    el.remove();
    after?.();
  };
  if (immediate || !motionEnabled(el)) return remove();
  el.inert = true;
  el.classList.remove("is-open");
  el.classList.add("is-closing");
  moveSurface(el, path, fold, 1, remove);
}

function frames(path, from, to) {
  // The centre moves on a shallow arc. Uniform scaling keeps type undistorted.
  // Sample the same curve in both directions. The old piecewise-linear
  // arc changed velocity abruptly at its midpoint, even during reversal.
  const points = [from];
  const sign = to > from ? 1 : -1;
  for (let n = 1; n < samples; n++) {
    const step = sign > 0 ? n / samples : 1 - n / samples;
    if (sign * (step - from) > 0 && sign * (to - step) > 0) points.push(step);
  }
  points.push(to);
  return points.map(f => {
    const lift = 0.22 * f * (1 - f);
    const visible = Math.min(1, (1 - f) / .72);
    const x = path.x * f, y = path.y * (f - lift);
    const scale = 1 - (1 - path.scale) * f;
    return {
      offset: (f - from) / (to - from),
      transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})`,
      opacity: path.opacity == null ? visible * visible * (3 - 2 * visible) : 1 - (1 - path.opacity) * f
    };
  });
}

function stopMotion(el, fallback = 0) {
  return running.get(el)?.() ?? fallback;
}

function stopAllMotion() {
  for (const stop of Array.from(running.values())) stop();
}

function moveSurface(el, path, from, to, done, shade) {
  stopMotion(el);
  const distance = Math.abs(to - from);
  if (distance < 0.005 || !motionEnabled(el)) {
    done?.();
    return;
  }
  const doc = el.ownerDocument, win = doc.defaultView;
  const reduce = win.matchMedia?.("(prefers-reduced-motion: reduce)");
  const options = {
    duration: Math.round((to ? path.close : path.open) * Math.sqrt(distance)),
    easing: to ? settle : path.easing || reveal,
    fill: "both"
  };
  if (!to && path.delay > 0) options.delay = path.delay;
  let animation, dim, timer;
  const finish = () => {
    if (running.get(el) !== interrupt) return;
    running.delete(el);
    win.clearTimeout(timer);
    reduce?.removeEventListener?.("change", finish);
    doc.removeEventListener("visibilitychange", finish);
    win.removeEventListener("resize", finish);
    if (animation) {
      animation.onfinish = animation.oncancel = null;
      animation.cancel();
    }
    dim?.cancel();
    done?.();
  };
  const interrupt = () => {
    const progress = animation?.effect?.getComputedTiming().progress ?? 0;
    finish();
    return from + (to - from) * progress;
  };
  running.set(el, interrupt);
  try {
    animation = el.animate(frames(path, from, to), options);
    if (shade?.animate) {
      const opacity = Number(shade.style.opacity || 1);
      dim = shade.animate([{ opacity: opacity * (1 - from) }, { opacity: opacity * (1 - to) }], options);
    }
    animation.onfinish = animation.oncancel = finish;
    reduce?.addEventListener?.("change", finish);
    doc.addEventListener("visibilitychange", finish);
    win.addEventListener("resize", finish);
    timer = win.setTimeout(finish, options.duration + (options.delay || 0) + 100);
  } catch (_) {
    // A detached pop-out window can lose its animation timeline mid-dismissal.
    finish();
  }
}

module.exports = { dismissSurface, frames, menuPath, motionEnabled, moveSurface, selectionPath, stopAllMotion, stopMotion, windowPath };
