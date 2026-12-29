"use strict";
const vm = require("node:vm");
const { assert, test } = require("../fixture.cjs");
const { viewerSource } = require("../../src/infrastructure/viewer-runtime.js");

function staticArticle() {
  const form = { nodeType: 1, getAttribute: () => "", elements: {length: 0},
    querySelector: selector => selector.includes("article") ? {} : null };
  const p = {nodeType: 1, closest: selector => selector === "form" ? form : null};
  return {form,p};
}
function scan(p) {
  const fn = viewerSource(function read(node) {return privacy.blockedForm(node);});
  return vm.runInNewContext(fn + "(node)", {node:p}, {timeout:1500});
}
test("static CMS form allows text only until the next read detects new fields", () => {
  const {form,p} = staticArticle();
  assert.equal(scan(p), false);
  form.elements.length = 1;
  assert.equal(scan(p), true);
  form.elements = undefined;
  assert.equal(scan(p), true);
});
test("forms require prose, reject clobbering and sensitive routes, and inspect shadow hosts", () => {
  const {form,p} = staticArticle();
  const inner = {nodeType:1, closest:() => null, getRootNode:() => ({host:p})};
  assert.equal(scan(inner), false);
  form.getAttribute = k => k === "action" ? "/checkout" : "";
  assert.equal(scan(inner), true);
  form.getAttribute = () => "";
  form.querySelector = () => null;
  assert.equal(scan(p), true);
  form.querySelector = () => ({});
  assert.equal(scan(p), true);
  form.querySelector = {};
  assert.equal(scan(p), true);
});
