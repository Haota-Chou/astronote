"use strict";

// One scalar describes a surface on its path. Zero is fully open, one is
// folded. Reversing samples the eased position, not the elapsed wall time.
const running = new Map();
const bend = 0.52;

function motionEnabled(el) {
  const doc = el?.ownerDocument;
  return Boolean(el?.isConnected && el.animate && doc?.defaultView && !doc.hidden &&
    !doc.defaultView.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function windowPath(rect, trigger, bounds) {
  if (!trigger || trigger.width <= 0 || trigger.height <= 0 || !rect.width || !rect.height) {
    return { x: 0, y: 12, scale: 0.92, open: 185, close: 130 };
  }
  const cx = trigger.left + trigger.width / 2, cy = trigger.top + trigger.height / 2;
  let scale = Math.min(0.32, Math.max(0.12, 88 / Math.max(rect.width, rect.height)));
  if (bounds) {
    // The last frame is centred on a small toolbar button near the edge.
    const dx = Math.min(cx - bounds.left, bounds.right - cx);
    const dy = Math.min(cy - bounds.top, bounds.bottom - cy);
    // A source can scroll out of view while a response is streaming.
    if (dx <= 0 || dy <= 0) return { x: 0, y: 0, scale: 0.92, open: 185, close: 130 };
    scale = Math.min(scale, 2 * dx / rect.width, 2 * dy / rect.height);
  }
  return {
    x: cx - (rect.left + rect.width / 2),
    y: cy - (rect.top + rect.height / 2),
    scale,
    open: 275, close: 195, easing: "cubic-bezier(.24,.76,.23,1)"
  };
}

function menuPath(above) {
  return { x: 0, y: above ? 4 : -4, scale: 0.8, open: 165, close: 115 };
}

function selectionPath(placement) {
  const x = placement === "side-right" ? -5 : placement === "side-left" ? 5 : 0;
  const y = placement === "top" ? 5 : placement === "bottom" ? -5 : 0;
  return { x, y, scale: 0.89, open: 155, close: 110 };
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
  const points = [from];
  if (Math.min(from, to) < bend && Math.max(from, to) > bend) points.push(bend);
  points.push(to);
  return points.map(f => {
    const lift = Math.min(f / bend, (1 - f) / (1 - bend)) * 0.072;
    const x = path.x * f, y = path.y * (f - lift);
    const scale = 1 - (1 - path.scale) * f;
    return {
      offset: (f - from) / (to - from),
      transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})`,
      opacity: path.opacity == null ? Math.min(1, (1 - f) / (1 - bend)) : 1 - (1 - path.opacity) * f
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
    easing: to ? "cubic-bezier(.44,0,.72,.44)" : path.easing || "cubic-bezier(.17,.78,.23,1)",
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
