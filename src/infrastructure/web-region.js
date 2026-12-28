"use strict";

const { currentPage, guardedRead } = require("./web-viewer.js");

// Guest surfaces are composited separately. Capturing the whole host window
// too early can include the selection overlay in an otherwise correct crop.
function webCrop(guest, rect, zoom) {
  const b = guest.getBoundingClientRect();
  const { left, top, right, bottom } = rect;
  if (![left, top, right, bottom, zoom].every(Number.isFinite) || zoom <= 0 ||
      right - left < 16 || bottom - top < 16 || left < b.left || top < b.top ||
      right > b.right || bottom > b.bottom) return null;
  const doc = guest.ownerDocument;
  const points = [[left + 1, top + 1], [right - 1, top + 1], [left + 1, bottom - 1], [right - 1, bottom - 1],
    [(left + right) / 2, (top + bottom) / 2]];
  if (!points.every(([x, y]) => doc.elementFromPoint(x, y) === guest)) return null;
  const x = Math.round((left - b.left) * zoom), y = Math.round((top - b.top) * zoom);
  const width = Math.min(Math.round((right - left) * zoom), Math.round(b.width * zoom) - x);
  const height = Math.min(Math.round((bottom - top) * zoom), Math.round(b.height * zoom) - y);
  return Number.isFinite(x + y + width + height) && width > 0 && height > 0 ? { x, y, width, height } : null;
}

function captureWebRegion(app, doc, rect) {
  const view = { app, rootEl: doc.body };
  const page = currentPage(view);
  if (!page?.guest.capturePage) return null;
  let zoom;
  try { zoom = require("electron").webFrame.getZoomFactor(); }
  catch (_) { return null; }
  const crop = webCrop(page.guest, rect, zoom);
  if (!crop) return null;
  // Always pass an explicit rectangle. On navigation discard the result
  // instead of taking another screenshot from the new page.
  return guardedRead(view, page, null, async guest => {
    const image = await guest.capturePage(crop);
    const dataUrl = image?.toDataURL?.();
    return dataUrl?.startsWith("data:image/png;base64,") ? dataUrl : null;
  });
}

module.exports = { captureWebRegion, webCrop };
