"use strict";

const {test, assert} = require("../fixture.cjs");
const {compound} = require("../../src/infrastructure/documents/compound.js");
const {legacySheets} = require("../../src/infrastructure/documents/biff.js");
const {legacyWord} = require("../../src/infrastructure/documents/binary-word.js");
const {legacySlides} = require("../../src/infrastructure/documents/binary-slides.js");

const word=n=>{const b=Buffer.alloc(2);b.writeUInt16LE(n);return b;};
const dword=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const bytes=(...values)=>Buffer.concat(values);
function record(type,...data) {
  const payload=bytes(...data);
  return bytes(word(type),word(payload.length),payload);
}

test("malformed or protected compound documents cannot be opened as plain text",()=>{
  const buffer=Buffer.alloc(1024);
  Buffer.from("d0cf11e0a1b11ae1","hex").copy(buffer);
  assert.throws(()=>compound(buffer,()=>true));
  const encrypted=Buffer.alloc(1024);
  encrypted.writeUInt16LE(0xa5ec);encrypted.writeUInt16LE(0xc1,2);encrypted.writeUInt16LE(256,10);
  assert.throws(()=>legacyWord({read:()=>encrypted},()=>true));
  assert.throws(()=>legacySlides({read:()=>encrypted},()=>true));
  const biff=bytes(record(0x809,word(0x600),word(5)),record(0x2f,word(1)),record(0xa));
  assert.throws(()=>legacySheets({has:()=>true,read:()=>biff},()=>true));
});

test("legacy Excel follows sheet order, continued strings and hidden rows without exposing formulas",()=>{
  const header=record(0x809,word(0x600),word(5)),eof=record(0xa);
  const name=Buffer.from("Ledger");
  const tab=offset=>record(0x85,dword(offset),Buffer.from([0,0,name.length,0]),name);
  const sst=bytes(record(0xfc,dword(1),dword(1),word(4),Buffer.from([1]),Buffer.from("河","utf16le")),
    record(0x3c,Buffer.from([1]),Buffer.from("流数据","utf16le")));
  const cell=(row,col)=>bytes(word(row),word(col),word(0));
  const start=header.length+tab(0).length+sst.length+eof.length;
  const data=bytes(header,tab(start),sst,eof,record(0x809,word(0x600),word(0x10)),
    record(0x208,word(1),Buffer.alloc(10),word(32)),record(0xfd,cell(0,0),dword(0)),
    record(0x27e,cell(0,2),dword(42*4+2)),record(0x27e,cell(1,0),dword(998*4+2)),eof);
  const source=legacySheets({has:()=>true,read:()=>data},()=>true);
  assert.deepEqual(source.names,["Ledger"]);
  assert.equal(source.text(1),"A1=河流数据\tC1=42");
});
