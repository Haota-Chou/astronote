"use strict";

const { test, assert } = require("../fixture.cjs");
const { matchesNoteDrop } = require("../../src/core/note-drop.js");

test("drag confirmation matches the full vault path including spaces, plus signs and literal percent escapes", () => {
  const vault="First Vault";
  const file="研究/阶段 + 3%20.md";
  const uri="obsidian://open?vault=First%20Vault&file="+encodeURIComponent(file);
  assert.equal(matchesNoteDrop(uri,vault,file),true);
  assert.equal(matchesNoteDrop(uri.slice(0,-3),vault,file),true);
  assert.equal(matchesNoteDrop("obsidian://open?file=a&vault=First+Vault",vault,"a.md"),true);
  assert.equal(matchesNoteDrop("obsidian://open?vault=First%20Vault&file=a%23b",vault,"a#b.md"),true);
  assert.equal(matchesNoteDrop(uri,vault,"阶段 + 3%20.md"),false);
  assert.equal(matchesNoteDrop(uri,vault,"研究/阶段 + 3 .md"),false);
});

test("foreign, ambiguous and multi-file drops cannot authorize reading a note", () => {
  const uri="obsidian://open?vault=One&file=Notes%2FA";
  for(const text of ["",null,"Notes/A.md","[[Notes/A]]",uri.replace("One","Two"),uri.replace("open","new"),
    uri.replace("vault","path"),uri.replace("file","another"),uri.replace("obsidian:","https:"),
    uri+"&path=/fake",uri+"&file=X",uri+"&vault=Two",uri+"#Other",uri+"\n"+uri,
    "obsidian://open?file=Notes%2FA",uri.replace("%2F","%252F"),uri.replace("Notes","Elsewhere")]){
    assert.equal(matchesNoteDrop(text,"One","Notes/A.md"),false,String(text));
  }
});
