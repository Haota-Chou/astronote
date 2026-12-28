"use strict";

function firstBelow(items, top) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function computePopoverRect({
  anchorRect,
  verticalAnchorRect,
  boundsRect,
  viewport,
  naturalWidth = 240,
  naturalHeight = 260,
  opts = {}
}) {
  const vw = Math.max(240, Number(viewport && viewport.width) || 1280);
  const vh = Math.max(200, Number(viewport && viewport.height) || 800);
  const aRect = anchorRect || { left: 16, top: 60, right: 120, bottom: 90, width: 104, height: 30 };
  const vRect = verticalAnchorRect || aRect;
  const hasBounds = boundsRect && boundsRect.width > 40 && boundsRect.height > 40;
  const pad = boundsRect && boundsRect.width < 260 ? 6 : 8;

  const minLeft = hasBounds ? Math.max(pad, boundsRect.left + pad) : pad;
  const maxRight = hasBounds ? Math.min(vw - pad, boundsRect.right - pad) : vw - pad;
  const minTop = hasBounds ? Math.max(pad, boundsRect.top + pad) : pad;
  const maxBottom = hasBounds ? Math.min(vh - pad, boundsRect.bottom - pad) : vh - pad;

  const rawAvailW = Math.max(120, Math.floor(maxRight - minLeft));
  const availW = Math.min(vw - pad * 2, Math.max(168, rawAvailW));
  const availH = Math.max(140, Math.floor(maxBottom - minTop));
  const gap = opts && typeof opts.gap === "number" ? opts.gap : 6;

  let width = null;
  let minWidth = null;
  let maxWidth = availW;

  if (opts && opts.matchAnchorWidth && vRect.width > 40) {
    const cap = opts.maxMatchWidth ? Math.min(vRect.width, opts.maxMatchWidth) : vRect.width;
    width = Math.round(Math.min(cap, availW));
    maxWidth = availW;
  } else {
    const reqMax = opts && opts.maxWidth ? opts.maxWidth : 300;
    const reqMin = opts && opts.minWidth ? opts.minWidth : 200;
    maxWidth = Math.round(Math.min(reqMax, availW));
    minWidth = Math.round(Math.min(reqMin, maxWidth));
  }

  const spaceAbove = Math.max(0, vRect.top - gap - minTop);
  const spaceBelow = Math.max(0, maxBottom - (vRect.bottom + gap));
  const preferTop = Boolean(opts && opts.placement === "top");
  const estH = Math.max(60, Math.round(naturalHeight || 200));

  let actualPlacement = preferTop ? "top" : "bottom";
  if (preferTop && spaceAbove < estH && spaceBelow > spaceAbove && spaceBelow >= 120) {
    actualPlacement = "bottom";
  } else if (!preferTop && spaceBelow < estH && spaceAbove > spaceBelow && spaceAbove >= 120) {
    actualPlacement = "top";
  }

  const sideSpace = actualPlacement === "top" ? spaceAbove : spaceBelow;
  const reqMaxH = opts && opts.maxHeight ? opts.maxHeight : 360;
  const maxHeight = Math.floor(Math.max(120, Math.min(reqMaxH, sideSpace > 110 ? sideSpace : availH, availH)));

  const effectiveAvailW = Math.max(120, Math.floor(maxRight - minLeft));
  const popW = Math.min(
    width !== null ? width : Math.max(minWidth || 0, Math.min(naturalWidth || maxWidth, maxWidth)),
    effectiveAvailW
  );
  const popH = Math.min(estH, maxHeight, availH);

  let left;
  if (opts && opts.align === "right") {
    const refRight = opts.verticalAnchorEl && vRect.right ? vRect.right : aRect.right;
    left = refRight - popW;
  } else if (opts && opts.align === "center") {
    const refRect = vRect.width >= popW ? vRect : hasBounds ? boundsRect : aRect;
    left = refRect.left + (refRect.width - popW) / 2;
  } else {
    left = opts && opts.matchAnchorWidth ? vRect.left : aRect.left;
  }
  const maxLeftAllowed = Math.max(minLeft, maxRight - popW);
  left = Math.round(Math.max(minLeft, Math.min(left, maxLeftAllowed)));

  let top = actualPlacement === "top" ? vRect.top - popH - gap : vRect.bottom + gap;
  const maxTopAllowed = Math.max(minTop, maxBottom - popH);
  top = Math.round(Math.max(minTop, Math.min(top, maxTopAllowed)));

  const anchorCenterX = aRect.left + (aRect.width || 0) / 2;
  const originX = Math.round(Math.max(14, Math.min(Math.max(14, popW - 14), anchorCenterX - left)));
  const originY = actualPlacement === "top" ? Math.round(popH) : 0;

  return {
    left,
    top,
    width,
    minWidth,
    maxWidth,
    maxHeight,
    popW: Math.round(popW),
    popH: Math.round(popH),
    actualPlacement,
    originX,
    originY,
    bounds: { minLeft, maxRight, minTop, maxBottom, availW, availH }
  };
}

module.exports = { computePopoverRect, firstBelow };
