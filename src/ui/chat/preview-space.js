"use strict";

// CSS pixels in the target's own renderer. Small gutters leave the chat
// scrollbar usable and a point on the link exposed throughout the hover.
function previewSpace(rect, target, viewport, pointerX) {
  const left = Math.ceil(Math.max(0, rect.left) + 10);
  const right = Math.floor(Math.min(viewport.width, rect.right) - 10);
  const top = Math.ceil(Math.max(0, rect.top) + 5);
  const bottom = Math.floor(Math.min(viewport.height, rect.bottom) - 5);
  // The gutter is for the preview, not for hit testing a partially scrolled link.
  if (target.bottom <= Math.max(0, rect.top) || target.top >= Math.min(viewport.height, rect.bottom) ||
      target.right <= Math.max(0, rect.left) || target.left >= Math.min(viewport.width, rect.right) ||
      right - left < 96) return null;
  const below = Math.ceil(target.bottom + 5);
  const above = Math.floor(target.top - 5);
  const up = bottom - below < Math.min(232, above - top);
  const room = up ? above - top : bottom - below;
  if (room < 58) return null;
  const width = Math.min(right - left, 392);
  const center = Number.isFinite(pointerX) ? pointerX : (target.left + target.right) / 2;
  return {
    left: Math.max(left, Math.min(right - width, Math.round(center - width / 2))),
    width, edge: up ? above : below, up, maxHeight: Math.min(room, 364)
  };
}

module.exports = { previewSpace };
