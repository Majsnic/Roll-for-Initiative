// Run: NODE_PATH=test/mock node test/bridge_contract_test.js
// Every game system's bridge has every method the shared code calls on it (GitHub issue #1:
// Cyberpunk RED / other systems had no atlasNoteOf / sheetOfCompanion, and Atlas sync crashed)
const fs = require("fs");
const path = require("path");
const I = require("../main.js")._internals;
const src = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
// methods called on "bridge." anywhere, except the ones only Cyberpunk RED's own rules call
const cpredOnly = new Set(["applyHit", "criticalInjury", "deathSaveRoll"]);
const guarded = new Set(["prime"]); // called only after checking it exists
const called = [...new Set([...src.matchAll(/bridge\.([a-zA-Z]+)\(/g)].map((m) => m[1]))];
for (const name of ["SheetBridge", "CyberBridge", "GenericBridge"]) {
  const C = I[name];
  ok(!!C, `${name} exported`);
  if (!C) continue;
  for (const m of called) {
    if (guarded.has(m)) continue;
    if (cpredOnly.has(m) && name !== "CyberBridge") continue;
    ok(typeof C.prototype[m] === "function", `${name}.${m}`);
  }
}
const g = Object.create(I.GenericBridge.prototype);
ok(g.sheetOfCompanion({}) === null && g.atlasNoteOf({}) === null, "other systems: no companion / Atlas note");
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
