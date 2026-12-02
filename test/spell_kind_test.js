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
(async () => {
ok(await A.spellKind("Shocking Grasp") === "damage", "damage spell");
ok(await A.spellKind("Cure Wounds") === "healing", "healing spell");
ok(await A.spellKind("Shield") === null, "spell with no damage: skipped");
ok(await A.spellKind("Bless") === null, "a note in the spell library with no damage: skipped");
ok(await A.spellKind("Rapier") === "damage", "weapon note: damage");
ok(await A.spellKind("Dagger") === "damage", "item note without properties: damage");
ok(await A.spellKind("Multiattack: Scimitar") === "damage", "an attack with no note: damage");
ok(await A.spellKind("Healing Word") === "healing", "no note, healing name: healing");
// a second note of the same name without the property (Combat+'s SRD copy) found first: the text decides
const srd = Object.assign(new ob.TFile(), { path: "Combat+ SRD/Spells/Fire Bolt.md", fm: { level: 0, school: "evocation", casting_time: "action" } });
notes["Fire Bolt"] = srd;
A.app.vault = { cachedRead: async (f) => (f === srd ? "---\nlevel: 0\n---\nOn a hit, the target takes 1d10 Fire damage." : ""), getMarkdownFiles: () => Object.values(notes) };
ok(await A.spellKind("Fire Bolt") === "damage", "spell note without the property: the text says damage");
const sh = Object.assign(new ob.TFile(), { path: "Combat+ SRD/Spells/Shield.md", fm: { level: 1, school: "abjuration", casting_time: "reaction" } });
notes["Shield"] = sh;
const rd = A.app.vault.cachedRead;
A.app.vault.cachedRead = async (f) => (f === sh ? "An imperceptible barrier... +5 bonus to AC, and you take no damage from Magic Missile." : rd(f));
notes["Warding"] = Object.assign(new ob.TFile(), { path: "Dungeons & Dragons/03. Kniha kouzel/Warding.md", fm: { level: 1, school: "Abjuration", "Damage / Effect": "Warding" } });
ok(await A.spellKind("Warding") === null, "Damage / Effect: Warding (no dice, no damage type): nothing");
ok(await A.spellKind("Shield") === null, "Shield's text mentions damage without dice: nothing");
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
})();
