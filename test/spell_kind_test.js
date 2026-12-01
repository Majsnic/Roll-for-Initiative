// Run: NODE_PATH=test/mock node test/spell_kind_test.js
const ob = require("obsidian");
const { AtlasLink } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const file = (path, fm) => Object.assign(new ob.TFile(), { path, fm });
const notes = {
  "Shocking Grasp": file("Dungeons & Dragons/03. Kniha  kouzel/Shocking Grasp.md", { level: 0, school: "Evocation", "Damage / Effect": "1d8 Lightning" }),
  "Shield": file("Dungeons & Dragons/03. Kniha  kouzel/Shield.md", { level: 1, school: "Abjuration" }),
  "Cure Wounds": file("Dungeons & Dragons/03. Kniha  kouzel/Cure Wounds.md", { level: 1, "Damage / Effect": "2d8 Healing" }),
  "Rapier": file("Dungeons & Dragons/06. Předměty/Rapier.md", { type: "weapon", damage: "1d8 piercing" }),
  "Dagger": file("Items/Dagger.md", {}),
  "Bless": file("Dungeons & Dragons/03. Kniha  kouzel/Bless.md", {}),
};
const A = Object.create(AtlasLink.prototype);
A.app = { metadataCache: { getFirstLinkpathDest: (n) => notes[n] || null, getFileCache: (f) => ({ frontmatter: f.fm }) } };
A.plugin = {
  bridge: { sheetPlugin: { settings: { spellLibraryFolder: "Dungeons & Dragons/03. Kniha  kouzel" } } },
  spellEffect: (n) => { const fm = notes[n] && notes[n].fm; const e = fm && fm["Damage / Effect"]; return e ? { kind: /heal/i.test(e) ? "healing" : "damage" } : null; },
};
ok(A.spellKind("Shocking Grasp") === "damage", "damage spell");
ok(A.spellKind("Cure Wounds") === "healing", "healing spell");
ok(A.spellKind("Shield") === null, "spell with no damage: skipped");
ok(A.spellKind("Bless") === null, "a note in the spell library with no damage: skipped");
ok(A.spellKind("Rapier") === "damage", "weapon note: damage");
ok(A.spellKind("Dagger") === "damage", "item note without properties: damage");
ok(A.spellKind("Multiattack: Scimitar") === "damage", "an attack with no note: damage");
ok(A.spellKind("Healing Word") === "healing", "no note, healing name: healing");
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
