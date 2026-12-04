// Run: NODE_PATH=test/mock node test/sheet_sources_test.js
// Other systems' player characters: a sheet plugin through the API, a YAML code block, note properties
const { GenericBridge, genericPreset, SHEET_SOURCES, yamlBlock, replaceYamlBlock, splitPair, getPath } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
(async () => {
  ok(JSON.stringify(splitPair("24/30")) === '{"cur":24,"max":30}' && splitPair(7).cur === 7, "24/30 and plain numbers");
  ok(getPath({ hp: { value: "3/5" } }, "hp.value") === "3/5", "dotted paths");
  const note = 'Intro\n\n```ttrpgsk-counters\n{"hp":{"label":"Hit points","type":"bar","value":"24/30"},"ac":15,"conditions":{"type":"tags","options":["Poisoned","Prone"],"value":[]}}\n```\n\nMore text\n';
  const obj = yamlBlock(note, "ttrpgsk-counters");
  ok(obj && obj.ac === 15, "finds the code block");
  ok(yamlBlock(note, "other") === null, "no block of that name");
  const back = replaceYamlBlock(note, "ttrpgsk-counters", { ...obj, ac: 16 });
  ok(back.startsWith("Intro\n\n```ttrpgsk-counters\n") && back.endsWith("```\n\nMore text\n") && yamlBlock(back, "ttrpgsk-counters").ac === 16, "rewrites only the block");

  // TTRPG Sheet Kit layout
  const files = { "Party/Kira.md": note };
  const fms = { "Party/Kira.md": { type: "player" } };
  const events = [];
  const app = {
    metadataCache: { getFileCache: (f) => ({ frontmatter: fms[f.path] }) },
    vault: { cachedRead: async (f) => files[f.path], process: async (f, fn) => { files[f.path] = fn(files[f.path]); f.stat.mtime++; }, getMarkdownFiles: () => [] },
    fileManager: { processFrontMatter: async (f, fn) => fn(fms[f.path]) },
    workspace: { trigger: (...a) => events.push(a) },
  };
  const src = { ...SHEET_SOURCES["ttrpg-sheet-kit"] }; delete src.name;
  const plugin = { app, settings: { generic: { ...genericPreset("pf2e"), ...src }, playersFolder: "" } };
  const b = new GenericBridge(plugin);
  const f = { path: "Party/Kira.md", basename: "Kira", stat: { mtime: 1 } };
  ok(b.isSheet(fms["Party/Kira.md"], f), "a player note with a sheet block is a sheet");
  await b.prime(f);
  let r = b.read(f);
  ok(r.hp === 24 && r.maxHp === 30 && r.ac === 15, "reads 24/30, AC 15: " + JSON.stringify({ hp: r.hp, max: r.maxHp, ac: r.ac }));
  await b.damage(f, 30);
  let o = yamlBlock(files["Party/Kira.md"], "ttrpgsk-counters");
  ok(o.hp.value === "0/30" && o.conditions.value.includes("Dying"), "damage written back as 0/30, Dying ticked: " + JSON.stringify(o.hp) + JSON.stringify(o.conditions));
  ok(o.hp.label === "Hit points" && o.conditions.options.length === 2, "the rest of the block kept");
  await b.heal(f, 5);
  o = yamlBlock(files["Party/Kira.md"], "ttrpgsk-counters");
  ok(o.hp.value === "5/30" && !o.conditions.value.includes("Dying"), "healed: 5/30, Dying gone");
  await b.addCondition(f, "Prone");
  ok(yamlBlock(files["Party/Kira.md"], "ttrpgsk-counters").conditions.value.includes("Prone"), "condition added to the block");
  ok(events.some((e) => e[0] === "roll-initiative:sheet-written"), "the tracker hears about it");

  // a sheet plugin through the API
  const store = { hp: 12, max: 20, conds: [] };
  const provider = {
    id: "my-sheets", name: "My Sheets",
    matches: (file) => file.path.startsWith("Heroes/"),
    read: () => ({ hp: store.hp, maxHp: store.max, ac: 14, mod: 3, conditions: store.conds, name: "Brann" }),
    setHp: async (file, v) => { store.hp = v; },
    addCondition: async (file, n) => store.conds.push(n),
  };
  plugin.sheetProviders = [provider];
  const h = { path: "Heroes/Brann.md", basename: "Brann", stat: { mtime: 1 } };
  ok(b.isSheet(undefined, h), "the plugin's note counts, even without properties");
  r = b.read(h);
  ok(r.hp === 12 && r.maxHp === 20 && r.ac === 14 && r.mod === 3 && r.name === "Brann" && r.provider === "my-sheets", "read through the plugin");
  await b.damage(h, 5);
  ok(store.hp === 7, "damage through its setHp: 7");
  await b.heal(h, 50);
  ok(store.hp === 20, "heal capped at max");
  await b.addCondition(h, "Frightened");
  ok(store.conds.includes("Frightened"), "condition through the plugin");
  const ro = { id: "ro", matches: (file) => file.path.startsWith("RO/"), read: () => ({ hp: 3, maxHp: 3 }) };
  plugin.sheetProviders = [ro];
  await b.damage({ path: "RO/X.md", basename: "X", stat: { mtime: 1 } }, 2);
  ok(true, "a read-only plugin: no crash");

  // registerSheetProvider on the plugin
  const Main = require("../main.js");
  const P = Main.default || Main;
  const host = Object.create(P.prototype);
  host.app = app;
  const off = host.registerSheetProvider(provider);
  ok(host.sheetProviders.length === 1 && host.sheetProviders[0] === provider, "registered");
  host.registerSheetProvider({ ...provider });
  ok(host.sheetProviders.length === 1, "same id replaces");
  off();
  let threw = false; try { host.registerSheetProvider({ id: "x" }); } catch (e) { threw = true; }
  ok(threw, "matches() and read() are required");
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
