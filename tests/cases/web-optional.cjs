"use strict";

const { assert, test } = require("../fixture.cjs");
const { autoArguments, validAutoAction } = require("../../src/core/web-intent.js");
const { validAction } = require("../../src/core/web-browse.js");

test("an optional empty model string means a normal automatic read without mutating the request", () => {
  const raw = Object.freeze({action:"read",query:""});
  assert.deepEqual(autoArguments(raw),{action:"read"});
  assert.equal(validAutoAction(autoArguments(raw)),true);
  assert.equal(validAutoAction(raw),false);
  assert.equal(validAction(raw),false);
  assert.equal(raw.query,"");
  const focused = Object.freeze({ action:"read", query:"重点" });
  assert.equal(autoArguments(focused),focused);
});

test("empty query handling cannot hide a destination, mixed call or invalid argument", () => {
  const inherited = Object.create({action:"read"});
  Object.assign(inherited,{query:"",other:1});
  for (const row of [null, {}, [], inherited, {action:"locate",query:""}, {action:"search",query:""},
    {action:"open",query:"",ref:"p1-1"}, {action:"visit",query:"",url:"https://example.org"},
    {action:"read",query:"",url:"https://example.org"}, {action:"read",query:"",ref:"p2-1"},
    {action:"read",query:"",command:"run"}, {action:"read",query:"\n"}, {action:"read",query:" "},
    {action:"read",query:false}, {action:"read",query:null}]) {
    assert.equal(autoArguments(row),row);
    assert.equal(validAutoAction(autoArguments(row)),false);
  }
});

test("same named controls keep distinct element identities without promoting duplicate or manual entries", () => {
  const { pickControls } = require("../../src/core/web-browse.js");
  const row = { label:"Open section", button:true, ordinal:4, section:"details" };
  const href = { label:"Open section", href:"https://example.org/section" };
  const items = [row,row,{...row,ordinal:7},{...row,section:"tab",ordinal:8},href,href];
  assert.deepEqual(pickControls("https://example.org/",items,true).map(r=>[r.kind,r.ordinal]),
    [["details",4],["details",7],["tab",8],["link",0]]);
  assert.deepEqual(pickControls("https://example.org/",items).map(r=>r.kind),["link"]);
});
