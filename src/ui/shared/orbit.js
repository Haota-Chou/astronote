"use strict";


const ORBIT_SPEED_DURATIONS = {
  muted: { card: 7.4, pill: 5.8, twinkle: 2.35 },
  low: { card: 5.6, pill: 4.4, twinkle: 1.95 },
  medium: { card: 4.2, pill: 3.3, twinkle: 1.65 },
  high: { card: 2.9, pill: 2.25, twinkle: 1.32 },
  xhigh: { card: 2.0, pill: 1.55, twinkle: 1.05 },
  max: { card: 1.45, pill: 1.12, twinkle: 0.85 },
  ultra: { card: 1.05, pill: 0.82, twinkle: 0.7 }
};

function resolveOrbitSpeedTier(effortOrTone) {
  const key = String(effortOrTone || "").toLowerCase();
  if (key === "ultra") return "ultra";
  if (key === "max") return "max";
  if (key === "xhigh") return "xhigh";
  if (key === "high" || key === "enabled" || key === "on") return "high";
  if (key === "low") return "low";
  if (key === "none" || key === "minimal" || key === "muted" || key === "off") return "muted";
  return "medium";
}

function isGeminiCrimsonActive(vendorId, effort) {
  return vendorId === "antigravity" && String(effort || "").toLowerCase() === "xhigh";
}

function attachOrbitEdgeEffect(el, tone = "default", variant = "card", opts = {}) {
  if (!el) return;
  el.classList.add("mais-orbit-card");
  if (variant === "pill") {
    el.classList.add("mais-orbit-pill");
  } else {
    el.classList.remove("mais-orbit-pill");
  }
  el.setAttribute("data-orbit-tone", tone || "default");

  const speedTier = resolveOrbitSpeedTier(opts && opts.speed ? opts.speed : tone);
  el.setAttribute("data-orbit-speed", speedTier);
  if (opts && opts.vendorId) {
    el.setAttribute("data-vendor", opts.vendorId);
  }
  if (opts && opts.geminiCrimson) {
    el.setAttribute("data-gemini-crimson", "true");
  } else {
    el.removeAttribute("data-gemini-crimson");
  }

  const speedCfg = ORBIT_SPEED_DURATIONS[speedTier] || ORBIT_SPEED_DURATIONS.medium;
  const orbitSec = variant === "pill" ? speedCfg.pill : speedCfg.card;
  if (el.style && typeof el.style.setProperty === "function") {
    el.style.setProperty("--mais-orbit-dur", `${orbitSec}s`);
    el.style.setProperty("--mais-orbit-twinkle-dur", `${speedCfg.twinkle}s`);
  }

  const updateParticleTimings = (ringNode) => {
    if (!ringNode || !ringNode.querySelectorAll) return;
    ringNode.setAttribute("data-orbit-speed", speedTier);
    const dots = ringNode.querySelectorAll(".mais-orbit-particle");
    for (const dot of dots) {
      const phaseAttr = dot.getAttribute ? dot.getAttribute("data-phase") : null;
      const phase = Number(phaseAttr || 0);
      if (dot.style && typeof dot.style.setProperty === "function") {
        dot.style.setProperty("--p-dur", `${orbitSec}s`);
        dot.style.setProperty("--p-delay", `${(phase * orbitSec).toFixed(3)}s`);
      }
    }
  };

  const existing = el.querySelector(":scope > .mais-orbit-ring");
  if (
    existing &&
    existing.getAttribute("data-variant") === variant &&
    existing.querySelector(".mais-orbit-border")
  ) {
    updateParticleTimings(existing);
    return;
  }
  if (existing) {
    existing.remove();
  }

  const ring = activeDocument.createElement("div");
  ring.className = "mais-orbit-ring";
  ring.setAttribute("aria-hidden", "true");
  ring.setAttribute("data-variant", variant);
  ring.setAttribute("data-orbit-speed", speedTier);

  // Each stroke follows the rounded edge, leaving the center transparent.
  const svg = "http://www.w3.org/2000/svg";
  const border = activeDocument.createElementNS(svg, "svg");
  border.setAttribute("class", "mais-orbit-border");
  border.setAttribute("focusable", "false");
  for (const segment of ["head", "mid", "tail"]) {
    const stroke = activeDocument.createElementNS(svg, "rect");
    stroke.setAttribute("class", "mais-orbit-spinner is-" + segment);
    stroke.setAttribute("width", "100%");
    stroke.setAttribute("height", "100%");
    stroke.setAttribute("rx", variant === "pill" ? "13" : "16");
    stroke.setAttribute("pathLength", "100");
    border.appendChild(stroke);
  }
  const glow = border.cloneNode(true);
  glow.classList.add("is-glow");
  ring.append(border, glow);

  const particles =
    variant === "pill"
      ? [
          { phase: -0.0, size: "3.0px", alpha: "0.96", star: true },
          { phase: -0.078, size: "2.2px", alpha: "0.78" },
          { phase: -0.194, size: "1.8px", alpha: "0.54", alt: true },
          { phase: -0.347, size: "2.1px", alpha: "0.70" },
          { phase: -0.5, size: "3.0px", alpha: "0.94", star: true },
          { phase: -0.583, size: "2.1px", alpha: "0.74" },
          { phase: -0.722, size: "1.8px", alpha: "0.52", alt: true },
          { phase: -0.867, size: "2.3px", alpha: "0.76" }
        ]
      : [
          { phase: -0.0, size: "3.6px", alpha: "1.0", star: true },
          { phase: -0.048, size: "2.7px", alpha: "0.84" },
          { phase: -0.104, size: "2.0px", alpha: "0.62" },
          { phase: -0.187, size: "2.5px", alpha: "0.78", alt: true },
          { phase: -0.278, size: "1.9px", alpha: "0.55" },
          { phase: -0.365, size: "3.0px", alpha: "0.88", star: true },
          { phase: -0.435, size: "2.0px", alpha: "0.60" },
          { phase: -0.5, size: "3.6px", alpha: "1.0", star: true },
          { phase: -0.548, size: "2.6px", alpha: "0.80" },
          { phase: -0.617, size: "1.9px", alpha: "0.56" },
          { phase: -0.709, size: "2.5px", alpha: "0.80", alt: true },
          { phase: -0.8, size: "3.0px", alpha: "0.90", star: true },
          { phase: -0.87, size: "2.1px", alpha: "0.62" },
          { phase: -0.939, size: "2.4px", alpha: "0.74", alt: true }
        ];
  for (const p of particles) {
    const dot = activeDocument.createElement("span");
    dot.className = `mais-orbit-particle${p.star ? " is-star" : ""}${p.alt ? " is-alt" : ""}`;
    dot.setAttribute("data-phase", String(p.phase));
    dot.style.setProperty("--p-delay", `${(p.phase * orbitSec).toFixed(3)}s`);
    dot.style.setProperty("--p-size", p.size);
    dot.style.setProperty("--p-alpha", p.alpha);
    dot.style.setProperty("--p-dur", `${orbitSec}s`);
    ring.appendChild(dot);
  }
  el.appendChild(ring);
}

function clearPopContentKeepingOrbit(target) {
  if (!target) return;
  if (target.classList && target.classList.contains("mais-popover-viewport")) {
    while (target.firstChild) {
      target.removeChild(target.firstChild);
    }
    return;
  }
  if (target._viewportEl) {
    while (target._viewportEl.firstChild) {
      target._viewportEl.removeChild(target._viewportEl.firstChild);
    }
    return;
  }
  for (const ch of Array.from(target.children)) {
    if (!ch.classList || !ch.classList.contains("mais-orbit-ring")) {
      target.removeChild(ch);
    }
  }
}

module.exports = {
  ORBIT_SPEED_DURATIONS,
  attachOrbitEdgeEffect,
  clearPopContentKeepingOrbit,
  isGeminiCrimsonActive,
  resolveOrbitSpeedTier,
};
