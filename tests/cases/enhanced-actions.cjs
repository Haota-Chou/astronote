"use strict";

const { assert, test, I } = require("../fixture.cjs");
const { entryUrl, noteEntries, searchEntry } = require("../../src/core/web-entry.js");

test("enhanced actions need a separate explicit bit and automatic browsing", () => {
  for (const saved of [null, {}, { enhancedActions:true }, {autoBrowseWeb:true}, ...[1,"yes",false,{},null].map(enhancedActions => ({autoBrowseWeb:true,enhancedActions}))])
    assert.equal(I.mergeSettings(saved).enhancedActions, false);
  assert.equal(I.mergeSettings({autoBrowseWeb:true,enhancedActions:true}).enhancedActions, true);
});

test("document entries work only after opt-in and retain destination checks", () => {
  for (const ext of ["pdf","DOCX","pptx","xlsx","csv"]) {
    const url = "https://archive.example.org/report." + ext + "?v=3";
    assert.equal(entryUrl(url,true), null);
    assert.equal(entryUrl(url,true,true), url);
    assert.equal(noteEntries("[report](" + url + ")",true)[0].url, url);
    assert.equal(searchEntry({url,title:"report"},true).url, url);
  }
  for (const path of ["a.pdf?url=b","post/action.csv","auth/a.xlsx","img.svg#x.pdf"]) {
    const url="https://archive.example.org/"+path;
    assert.equal(entryUrl(url,true,true),url);
  }
  for (const suffix of ["signin/t.pdf","auth/a.xlsx?access_token=blocked","a.docm","a.pdf.exe","a.pdf?token=aaa","test.xlsm","e.doc","x.zip/foo.pdf","app.exe?x=a.pdf","img.svg?signature=blocked"]) {
    assert.equal(entryUrl("https://archive.example.org/" + suffix,true,true),null, suffix);
  }
});
