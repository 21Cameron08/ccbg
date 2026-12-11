/**
 * Main / pause menu. One list of items on screen at a time; the same three verbs
 * (move, choose, back) work from keyboard, mouse, touch and gamepad.
 *
 * handlers: act(name, item) for buttons, opt(name, dir) -> label for settings rows,
 * label(name) -> current label, focus(screen, item) when the highlight lands on a row,
 * device(kind) when an input device is used.
 */
export class Menu {
  constructor(root, handlers) {
    this.root = root;
    this.h = handlers;
    this.open = true;
    this.screen = 'loading';
    this.stack = [];
    this.index = 0;
    this.memory = {};                // last highlighted row per screen
    this._pad = {};
    this._rep = { dir: null, t: 0 };
    this.screens = {};
    for (const el of root.querySelectorAll('.screen')) {
      const name = el.dataset.name;
      const items = [...el.querySelectorAll('.item')];
      this.screens[name] = { el, items };
      items.forEach((it, i) => {
        it.id = `mi-${name}-${i}`;
        it.addEventListener('click', (e) => {
          if (this.screen !== name) return;
          this.select(i);
          const dir = e.target.dataset ? e.target.dataset.dir : null;   // the arrows on a settings row
          if (dir) this.adjust(+dir); else this.choose();
        });
        it.addEventListener('pointermove', (e) => {
          if (e.pointerType === 'mouse' && this.screen === name && this.index !== i) this.select(i);
        });
      });
    }
    this.refresh();
  }

  get items() { return this.screens[this.screen] ? this.screens[this.screen].items : []; }

  /** Rewrite the value shown on every settings row. */
  refresh() {
    for (const it of this.root.querySelectorAll('.item[data-opt]')) {
      it.querySelector('.val').textContent = this.h.label(it.dataset.opt);
    }
  }

  show(screen, push = false) {
    if (push) this.stack.push(this.screen);
    else { this.stack.length = 0; this.memory = {}; this.index = 0; }      // a fresh menu starts on its first row
    this._set(screen, !push);
  }

  _set(screen, fresh = false) {
    if (!fresh) this.memory[this.screen] = this.index;
    this.screen = screen;
    this.open = true;
    this.root.dataset.screen = screen;
    this.root.classList.remove('closed');
    for (const [name, s] of Object.entries(this.screens)) s.el.hidden = name !== screen;
    this.refresh();
    this.select(Math.min(this.memory[screen] || 0, Math.max(this.items.length - 1, 0)));
    this.root.focus({ preventScroll: true });
  }

  close() {
    this.memory[this.screen] = this.index;
    this.open = false;
    this.stack.length = 0;
    this.root.classList.add('closed');
  }

  select(i) {
    const items = this.items;
    if (!items.length) return;
    this.index = (i + items.length) % items.length;
    items.forEach((it, k) => it.classList.toggle('sel', k === this.index));
    const cur = items[this.index];
    this.root.setAttribute('aria-activedescendant', cur.id);
    if (cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
    if (this.h.focus && this.open) this.h.focus(this.screen, cur);
  }

  move(d) { this.select(this.index + d); }

  choose() {
    const it = this.items[this.index];
    if (!it) return;
    if (it.dataset.opt) this.adjust(1);
    else if (it.dataset.act === 'back') this.back();
    else this.h.act(it.dataset.act, it);
  }

  /** Left / right on a settings row. */
  adjust(dir) {
    const it = this.items[this.index];
    if (!it || !it.dataset.opt) return;
    this.h.opt(it.dataset.opt, dir);
    this.refresh();
  }

  back() {
    if (this.stack.length) this._set(this.stack.pop());
    else if (this.screen === 'pause') this.h.act('resume');
  }

  /** Returns true when the key was used. */
  key(e) {
    if (!this.open || this.screen === 'loading') return false;
    const once = ['Enter', 'NumpadEnter', 'Space', 'Escape', 'Backspace'].includes(e.code);
    if (once && e.repeat) return true;
    switch (e.code) {
      case 'ArrowUp': case 'KeyW': this.move(-1); break;
      case 'ArrowDown': case 'KeyS': this.move(1); break;
      case 'ArrowLeft': case 'KeyA': this.adjust(-1); break;
      case 'ArrowRight': case 'KeyD': this.adjust(1); break;
      case 'Enter': case 'NumpadEnter': case 'Space': this.choose(); break;
      case 'Escape': case 'Backspace': this.back(); break;
      case 'Tab': this.move(e.shiftKey ? -1 : 1); break;
      default: return false;
    }
    this.h.device('kb');
    return true;
  }

  /** Poll the gamepad: d-pad or left stick moves, A chooses, B goes back, Start pauses / resumes. */
  update() {
    const t = performance.now() / 1000;      // real time: repeats keep their pace at any frame rate
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let p = null;
    for (const g of pads) if (g) { p = g; break; }
    // a pad only shows up once a button is pressed, and that first press should count
    if (!p) { this._pad = {}; return; }
    const b = (i) => !!(p.buttons[i] && p.buttons[i].pressed);
    const ax = p.axes[0] || 0, ay = p.axes[1] || 0;
    const now = {
      up: b(12) || ay < -0.55, down: b(13) || ay > 0.55,
      left: b(14) || ax < -0.6, right: b(15) || ax > 0.6,
      a: b(0), b: b(1), start: b(9),
    };
    const was = this._pad;
    const hit = (k) => now[k] && !was[k];
    let used = false;
    if (hit('start')) {
      used = true;
      if (!this.open) this.h.act('pause');
      else if (this.screen === 'pause' || this.stack[0] === 'pause') this.h.act('resume');
    }
    const dir = now.up ? 'up' : now.down ? 'down' : now.left ? 'left' : now.right ? 'right' : null;
    const rep = this._rep;
    if (!this.open || this.screen === 'loading' || hit('start')) { rep.dir = dir; rep.t = t + 0.38; }
    else {
      // held directions repeat after a beat
      let fire = false;
      if (dir !== rep.dir) { rep.dir = dir; rep.t = t + 0.38; fire = !!dir; }
      else if (dir && t >= rep.t) { rep.t = t + 0.13; fire = true; }
      if (fire) {
        used = true;
        if (dir === 'up') this.move(-1); else if (dir === 'down') this.move(1);
        else this.adjust(dir === 'left' ? -1 : 1);
      }
      if (hit('a')) { used = true; this.choose(); }
      else if (hit('b')) { used = true; this.back(); }
    }
    this._pad = now;
    if (used) this.h.device('pad');
  }
}
