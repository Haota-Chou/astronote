"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  dismissSurface, frames, menuPath, motionEnabled, moveSurface, selectionPath,
  stopAllMotion, stopMotion, windowPath
} = require("../../src/ui/shared/motion.js");

function sample(t) {
  const timers = new Map(), animations = [];
  const media = new EventTarget(), win = new EventTarget(), doc = new EventTarget();
  media.matches = false;
  doc.defaultView = Object.assign(win, {
    matchMedia(query) {
      assert.equal(query, "(prefers-reduced-motion: reduce)");
      return media;
    },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  const classes = new Set(["is-open"]);
  const el = {
    ownerDocument: doc, isConnected: true, inert: false,
    classList: { add: k => classes.add(k), remove: k => classes.delete(k) },
    remove() { this.isConnected = false; },
    animate(keys, opts) {
      const a = {
        keys, opts, progress: 0, cancelled: 0,
        effect: { getComputedTiming() { return { progress: a.progress }; } },
        cancel() { a.cancelled++; a.oncancel?.(); }
      };
      animations.push(a);
      return a;
    }
  };
  t.after(() => stopMotion(el));
  return { el, doc, win, media, animations, timers, classes };
}

const rect = { left: 250, top: 200, width: 680, height: 500 };
const source = { left: 945, top: 37, width: 30, height: 26 };
const path = windowPath(rect, source);

test("window endpoints follow the actual button centre on either side", () => {
  assert.equal(path.x, 370);
  assert.equal(path.y, -400);
  assert.ok(path.scale > 0 && path.scale < 0.25);
  const other = windowPath(rect, { ...source, left: 12, top: 710 });
  assert.equal(other.x, -563);
  assert.equal(other.y, 273);
  assert.equal(other.scale, path.scale);
  assert.ok(path.close < path.open && path.open < 300);
});

test("folding stays within both edges of narrow left and right panes", () => {
  for (const left of [45, 940]) {
    const bounds = { left, top: 40, right: left + 232, bottom: 520 };
    const panel = { left: left + 5, top: 87, width: 222, height: 380 };
    for (const x of [left + 3, left + 201]) {
      for (const y of [43, 479]) {
        const p = windowPath(panel, { left: x, top: y, width: 24, height: 28 }, bounds);
        assert.ok(p.scale > 0);
        const cx = panel.left + panel.width / 2 + p.x, cy = panel.top + panel.height / 2 + p.y;
        assert.equal(cx, x + 12);
        assert.equal(cy, y + 14);
        assert.ok(cx - panel.width * p.scale / 2 >= left && cx + panel.width * p.scale / 2 <= bounds.right);
        assert.ok(cy - panel.height * p.scale / 2 >= bounds.top && cy + panel.height * p.scale / 2 <= bounds.bottom);
      }
    }
  }
});

test("a source scrolled behind the composer cannot drag the panel out of its pane", () => {
  const p = windowPath(rect, { ...source, top: 980 }, { top: 40, left: 220, right: 1000, bottom: 720 });
  assert.equal(p.y, 0);
  assert.equal(p.x, 0);
  assert.ok(p.scale > 0.9);
});

test("menu motion leaves room for fractional pixels inside the six pixel anchor gap", () => {
  for (const above of [true, false]) {
    const p = menuPath(above);
    assert.ok(Math.abs(p.y) <= 4);
  }
});

test("no visible trigger uses a small local reveal without travelling to a screen corner", () => {
  for (const trigger of [undefined, null, { ...source, width: 0 }, { ...source, height: 0 }]) {
    const p = windowPath(rect, trigger);
    assert.equal(p.x, 0);
    assert.ok(Math.abs(p.y) < 20 && p.scale > 0.88 && p.scale < 1);
  }
});

test("both directions share the same bend, rest at full size and only composite geometry and opacity", () => {
  const entering = frames(path, 1, 0), leaving = frames(path, 0, 1);
  assert.ok(entering.length >= 3);
  assert.deepEqual(entering.map(f => f.transform), leaving.map(f => f.transform).reverse());
  assert.deepEqual(entering.map(f => f.opacity), leaving.map(f => f.opacity).reverse());
  assert.equal(entering.at(-1).transform, "translate3d(0px, 0px, 0) scale(1)");
  assert.equal(entering[0].opacity, 0);
  assert.equal(entering.at(-1).opacity, 1);
  for (const a of [entering, leaving, frames(path, 0.45, 0), frames(path, 0.03, 1)]) {
    assert.equal(Math.abs(a[0].offset), 0);
    assert.equal(a.at(-1).offset, 1);
    a.forEach((f, i) => {
      assert.deepEqual(Object.keys(f).sort(), ["offset", "opacity", "transform"]);
      if (i) assert.ok(f.offset > a[i - 1].offset);
      assert.ok(f.opacity >= 0 && f.opacity <= 1);
    });
  }
});

test("a floating surface travels toward its selected edge or passage", () => {
  assert.ok(menuPath(true).y > 0 && menuPath(false).y < 0);
  assert.ok(selectionPath("top").y > 0 && selectionPath("bottom").y < 0);
  assert.ok(selectionPath("side-left").x > 0 && selectionPath("side-right").x < 0);
  assert.equal(selectionPath("side-right").y, 0);
  assert.ok(menuPath(true).open < path.open);
});

test("reduced motion, a detached target, a hidden owner and missing Web Animations are synchronous", t => {
  for (const alter of [
    s => { s.media.matches = true; }, s => { s.el.isConnected = false; },
    s => { s.doc.hidden = true; }, s => { s.el.animate = undefined; }
  ]) {
    const s = sample(t); alter(s);
    assert.equal(motionEnabled(s.el), false);
    let done = 0;
    dismissSurface(s.el, path, false, () => done++);
    assert.equal(done, 1);
    assert.equal(s.el.isConnected, false);
    assert.equal(s.animations.length + s.timers.size, 0);
  }
});

test("reversing twice starts at the eased visual position with a shorter duration", t => {
  const { el, animations: a } = sample(t);
  moveSurface(el, path, 1, 0);
  a[0].progress = 0.75;
  const first = stopMotion(el);
  assert.equal(first, 0.25);
  moveSurface(el, path, first, 1);
  assert.equal(a[1].keys[0].transform, frames(path, 0.25, 1)[0].transform);
  assert.ok(a[1].opts.duration < path.close);
  a[1].progress = 0.5;
  const second = stopMotion(el);
  assert.equal(second, 0.625);
  moveSurface(el, path, second, 0);
  assert.ok(a[2].opts.duration < path.open);
  assert.equal(a[2].keys[0].transform, frames(path, 0.625, 0)[0].transform);
  assert.deepEqual(a.map(x => x.cancelled), [1, 1, 0]);
});

test("interaction is released before the closing animation and cleanup runs once", t => {
  const { el, animations, classes, timers } = sample(t);
  let removed = 0;
  dismissSurface(el, menuPath(true), false, () => removed++);
  assert.ok(el.isConnected && el.inert && !classes.has("is-open") && classes.has("is-closing"));
  const a = animations[0], finish = a.onfinish, timer = Array.from(timers.keys())[0];
  finish(); timer(); finish();
  assert.equal(removed, 1);
  assert.equal(el.isConnected, false);
  assert.equal(a.cancelled, 1);
  assert.equal(timers.size, 0);
  assert.equal(stopMotion(el, 1), 1);
});

test("discarding a surface in its first frame cannot flash an exit or hold a timer", t => {
  const { el, animations, timers } = sample(t);
  moveSurface(el, path, 1, 0);
  dismissSurface(el, path, false);
  assert.equal(animations.length, 1);
  assert.equal(el.isConnected, false);
  assert.equal(timers.size, 0);
});

test("a stale finish signal cannot cancel the replacement movement", t => {
  const { el, animations: a, timers } = sample(t);
  moveSurface(el, path, 1, 0);
  const old = a[0].onfinish;
  moveSurface(el, path, 0.5, 0);
  old();
  assert.equal(a[1].cancelled, 0);
  assert.equal(timers.size, 1);
  a[1].onfinish();
  assert.equal(timers.size, 0);
});

test("visibility, resize and media changes drop a closing layer immediately", t => {
  for (const [obj, event] of [["doc", "visibilitychange"], ["win", "resize"], ["media", "change"]]) {
    const s = sample(t);
    dismissSurface(s.el, path, false);
    s[obj].dispatchEvent(new Event(event));
    assert.equal(s.el.isConnected, false);
    assert.equal(s.timers.size, 0);
  }
});

test("timeout and animation cancellation both release a surface", t => {
  for (const trigger of [s => s.animations[0].oncancel(), s => Array.from(s.timers.keys())[0]()]) {
    const s = sample(t);
    dismissSurface(s.el, path, false);
    trigger(s);
    assert.equal(s.el.isConnected, false);
    assert.equal(s.timers.size, 0);
    assert.equal(s.animations[0].cancelled, 1);
  }
});

test("an unavailable timeline cannot prevent dismissal or orphan a backdrop", t => {
  const { el, animations, timers } = sample(t);
  const bg = { style: { opacity: "0.8" }, animate() { throw Error("lost window"); } };
  let count = 0;
  moveSurface(el, path, 0, 1, () => count++, bg);
  assert.equal(animations[0].cancelled, 1);
  assert.equal(count, 1);
  assert.equal(timers.size, 0);
  assert.equal(stopMotion(el, 1), 1);
});

test("unload releases every pending move and its owner's dimmer", t => {
  const s = sample(t), other = sample(t);
  const bg = { style: { opacity: "0.85" }, animate: s.el.animate };
  moveSurface(s.el, path, 0.5, 0, null, bg);
  assert.deepEqual(s.animations[1].keys.map(f => f.opacity), [0.425, 0.85]);
  dismissSurface(other.el, path, false);
  stopAllMotion();
  assert.equal(s.timers.size + other.timers.size, 0);
  assert.equal(other.el.isConnected, false);
  assert.equal(s.el.isConnected, true);
  assert.deepEqual(s.animations.map(a => a.cancelled), [1, 1]);
});

const { replySurfaces } = require("../../src/ui/chat/reveal.js");

function area(top, height, children = []) {
  return {
    children, offsetHeight: height, clientHeight: height,
    getBoundingClientRect: () => ({ top, bottom: top + height, height })
  };
}

test("only short visible replies move individual lines and never mutate offscreen content", () => {
  const list = area(40, 200);
  const rows = [area(20, 20), area(40, 40), area(80, 5), area(90, 0), area(240, 10)];
  const body = area(20, 230, rows);
  const tools = [area(0, 39), area(220, 21), area(255, 10)];
  assert.deepEqual(replySurfaces(list, body, tools), [rows[1], rows[2], tools[1]]);
  assert.deepEqual(replySurfaces(list, area(240, 40, rows), tools), [tools[1]]);
});

test("tall documents and large tables need no extra layer or row walk", () => {
  const list = area(400, 200);
  const table = area(-4500, 5010);
  Object.defineProperty(table, "children", { get() { throw Error("walked large body"); } });
  const controls = [area(510, 28)];
  assert.deepEqual(replySurfaces(list, table, controls), controls);
  const short = area(410, 70, Array.from({ length: 7 }, (_, i) => area(410 + i * 10, 10)));
  assert.deepEqual(replySurfaces(list, short, controls), [short, ...controls]);
});

test("a delayed entrance stays readable, has a bounded fallback and yields to interruption", t => {
  const { el, animations, timers, media } = sample(t);
  const entry = { x: 0, y: 4, scale: 1, open: 145, close: 100, opacity: 0.56, delay: 70 };
  let calls = 0;
  const complete = () => calls++;
  moveSurface(el, entry, 1, 0, complete);
  const [first] = animations;
  assert.equal(first.opts.delay, 70);
  assert.deepEqual([...timers.values()], [315]);
  assert.ok(first.keys.every(k => k.opacity >= 0.56));
  assert.equal(first.keys.at(-1).opacity, 1);
  first.progress = null;
  assert.equal(stopMotion(el), 1);
  assert.equal(calls, 1);
  assert.equal(timers.size, 0);
  moveSurface(el, entry, 1, 0, complete);
  media.matches = true;
  media.dispatchEvent(new Event("change"));
  assert.equal(timers.size, 0);
  assert.equal(calls, 2);
  assert.equal(animations[1].cancelled, 1);
  media.matches = false;
  moveSurface(el, entry, 0, 1);
  assert.equal(animations.at(-1).opts.delay, undefined);
});

test("a window follows a smooth bend with no midpoint speed jump or launch flash", () => {
  const items=frames(path,0,1);
  const ys=items.map(f=>Number(f.transform.split(", ")[1].split("px")[0]));
  const slopes=ys.slice(1).map((y,i)=>(y-ys[i])/(items[i+1].offset-items[i].offset));
  assert.ok(items.length>=15&&items.length<=25);
  for (let i=1;i<slopes.length;i++) {
    assert.ok(Math.abs(slopes[i]-slopes[i-1]) < Math.abs(path.y)*.04);
    assert.ok(items[i].opacity<=items[i-1].opacity);
  }
  assert.ok(items.at(-2).opacity<.04);
  assert.ok(Math.abs(ys[8]/path.y-.445)<.001);
});

test("menus, selections and panels ease into rest on both paths with no overshoot", t => {
  for(const track of [menuPath(true),selectionPath("top"),path]) {
    if (track!==path) {
      assert.ok(track.scale>=.93 && track.scale<1);
      assert.ok(track.open>=175 && track.open<=215);
    }
    const s=sample(t);
    for (const to of [0,1]) {
      moveSurface(s.el,track,1-to,to);
      const {duration,easing}=s.animations.at(-1).opts;
      const [x0,y0,x1,y1]=easing.slice(13,-1).split(",").map(Number);
      assert.ok(x0>0&&x1<1&&x0<x1);
      assert.ok(y0>=0 && y0/x0<2.3);
      assert.equal(y1,1);
      assert.equal(duration,to?track.close:track.open);
      assert.ok(track.close<track.open&&track.close>=125);
    }
  }
});
