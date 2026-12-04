const notices = [];
class Base { constructor(app) { this.app = app; } }
function el() { const e = { kids: [], cls: new Set(), text: "", style: {}, checked: false, onclick: null, onchange: null,
  createEl(t, o = {}) { const k = el(); k.tag = t; k.text = o.text || ""; (o.cls || "").split(" ").filter(Boolean).forEach((c) => k.cls.add(c)); if (o.type) k.type = o.type; this.kids.push(k); return k; },
  createDiv(o = {}) { return this.createEl("div", o); }, createSpan(o = {}) { return this.createEl("span", o); },
  addClass(c) { this.cls.add(c); }, empty() { this.kids = []; }, setText(t) { this.text = t; } }; return e; }
class Modal extends Base { constructor(app) { super(app); this.contentEl = el(); this.modalEl = el(); this.containerEl = el(); } open() { Modal.opened.push(this); this.onOpen && this.onOpen(); } close() { this.closed = true; this.onClose && this.onClose(); } }
Modal.opened = [];
class Notice { constructor(m) { notices.push(m); } }
const stub = new Proxy({}, { get: (t, k) => k === "__esModule" ? false : (k in t ? t[k] : class {}) });
const made = {};
module.exports = new Proxy({ Modal, Notice, notices, Plugin: class extends Base {}, normalizePath: (p) => p, setIcon() {}, parseYaml: (t) => JSON.parse(t), stringifyYaml: (o) => JSON.stringify(o) + "\n" }, { get: (t, k) => (k in t ? t[k] : (made[k] || (made[k] = class {}))) });
