'use strict';
// 입력 양식(TUI). 칸 · 선택 · 체크 · 링크 · 버튼을 세로로 두고 Tab 으로 옮겨 다닌다.
// 그리기는 term.js 의 Screen(이중 버퍼)에 맡기고, 키 입력이 여러 개 몰려 와도(붙여 넣기 · 빠른 입력) 한 틱에 한 번만 그린다.
// 넓은 터미널은 "이름  [값]" 한 줄, 좁은 터미널(휴대폰 Termux 세로 화면 등)은 이름 줄 아래에 값 줄을 둔다.
// 칸이 화면보다 많으면 지금 칸이 보이게 위아래로 밀어 그린다. 터미널 커서를 입력 위치에 두어 한글 입력기의
// 조합 중 글자가 그 자리에 보이게 한다
const { graphemes, graphemeWidth, textWidth, fit, wrap } = require('./width');
const { Terminal, MIN_COLS, MIN_ROWS } = require('./term');

/** 한 줄 입력 칸. secret 이면 글자마다 * 로 보인다 */
class Field {
  constructor(o) {
    this.type = 'field';
    this.key = o.key;
    this.label = o.label;
    this.secret = !!o.secret;
    this.multiline = !!o.secret;
    this.placeholder = o.placeholder || '';
    this.show = o.show || (() => true);
    this.g = graphemes(o.value || '');
    this.cur = this.g.length;
    this.scroll = 0;
  }

  get value() {
    return this.g.join('');
  }

  set value(v) {
    this.g = graphemes(v || '');
    this.cur = this.g.length;
    this.scroll = 0;
  }

  /** 넣은 글. 암호가 아닌 칸은 줄바꿈 · 탭을 공백으로, 다른 제어 문자는 버림 */
  insert(text) {
    let t = String(text);
    if (!this.multiline) {
      t = t.replace(/[\r\n\t]+/g, ' ');
    }
    t = t.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
    const add = graphemes(t);
    this.g.splice(this.cur, 0, ...add);
    this.cur += add.length;
    // 앞 글자와 합쳐지는 글자(결합 문자)가 들어왔으면 다시 나눔
    const all = graphemes(this.g.join(''));
    if (all.length !== this.g.length) {
      const before = graphemes(this.g.slice(0, this.cur).join('')).length;
      this.g = all;
      this.cur = before;
    }
  }

  wordStart(i) {
    while (i > 0 && /\s/.test(this.g[i - 1])) {
      i--;
    }
    while (i > 0 && !/\s/.test(this.g[i - 1])) {
      i--;
    }
    return i;
  }

  wordEnd(i) {
    while (i < this.g.length && /\s/.test(this.g[i])) {
      i++;
    }
    while (i < this.g.length && !/\s/.test(this.g[i])) {
      i++;
    }
    return i;
  }

  /** 키를 처리했으면 true */
  handle(k) {
    switch (k.name) {
      case 'left': this.cur = Math.max(0, this.cur - 1); return true;
      case 'right': this.cur = Math.min(this.g.length, this.cur + 1); return true;
      case 'home': case 'ctrl-a': this.cur = 0; return true;
      case 'end': case 'ctrl-e': this.cur = this.g.length; return true;
      case 'word-left': this.cur = this.wordStart(this.cur); return true;
      case 'word-right': this.cur = this.wordEnd(this.cur); return true;
      case 'backspace':
        if (this.cur > 0) {
          this.g.splice(this.cur - 1, 1);
          this.cur--;
        }
        return true;
      case 'delete': case 'ctrl-d':
        this.g.splice(this.cur, 1);
        return true;
      case 'ctrl-u': this.g.splice(0, this.cur); this.cur = 0; return true;
      case 'ctrl-k': this.g.splice(this.cur); return true;
      case 'ctrl-w': {
        const s = this.wordStart(this.cur);
        this.g.splice(s, this.cur - s);
        this.cur = s;
        return true;
      }
      default: return false;
    }
  }

  /** 화면에 보일 글자(암호는 *) */
  shown(i) {
    return this.secret ? '*' : this.g[i];
  }

  /**
   * 칸을 그린다. 너비 w 안에서 커서가 보이게 가로로 민다
   * @return {number|null} 포커스가 있으면 커서 x
   */
  render(scr, x, y, w, focused) {
    const style = focused ? 'fieldFocus' : 'field';
    scr.fill(x, y, w, style);
    if (!this.g.length) {
      if (this.placeholder) {
        scr.text(x, y, fit(this.placeholder, w - 1), focused ? 'fieldFocus' : 'dim', x + w);
      }
      return focused ? x : null;
    }
    const inner = w - 1;
    if (this.cur < this.scroll) {
      this.scroll = this.cur;
    }
    const widthOf = (a, b) => {
      let s = 0;
      for (let i = a; i < b; i++) {
        s += graphemeWidth(this.shown(i)) || 1;
      }
      return s;
    };
    while (this.scroll < this.cur && widthOf(this.scroll, this.cur) > inner - (this.scroll > 0 ? 1 : 0)) {
      this.scroll++;
    }
    let cx = x;
    if (this.scroll > 0) {
      cx = scr.text(cx, y, '<', 'dim', x + w);
    }
    let cursorX = cx;
    for (let i = this.scroll; i < this.g.length; i++) {
      if (i === this.cur) {
        cursorX = cx;
      }
      const ch = this.shown(i);
      const gw = graphemeWidth(ch) || 1;
      if (cx + gw > x + inner) {
        scr.text(x + w - 1, y, '>', 'dim', x + w);
        break;
      }
      // 줄바꿈 · 탭(암호 칸)은 보이는 글자로
      cx = scr.text(cx, y, /^[\r\n\t]$/.test(ch) ? '~' : ch, style, x + inner);
    }
    if (this.cur >= this.g.length) {
      cursorX = cx;
    }
    return focused ? cursorX : null;
  }
}

/** 여러 값 중 하나 고르기 (←/→ · Space) */
class Choice {
  constructor(o) {
    this.type = 'choice';
    this.key = o.key;
    this.label = o.label;
    this.options = o.options;
    this.index = Math.max(0, o.options.findIndex((x) => x.value === o.value));
    this.show = o.show || (() => true);
  }

  get value() {
    return this.options[this.index].value;
  }

  handle(k) {
    if (k.name === 'left') {
      this.index = (this.index + this.options.length - 1) % this.options.length;
      return true;
    }
    if (k.name === 'right' || k.text === ' ') {
      this.index = (this.index + 1) % this.options.length;
      return true;
    }
    return false;
  }

  render(scr, x, y, w, focused) {
    let cx = x;
    this.options.forEach((o, i) => {
      const on = i === this.index;
      const label = on ? `(*) ${o.label}` : `( ) ${o.label}`;
      if (cx + textWidth(label) > x + w) {
        return;
      }
      cx = scr.text(cx, y, label, on ? (focused ? 'focus' : 'bold') : '', x + w);
      cx += 2;
    });
    return focused ? x : null;
  }

  /** 줄이 좁으면 선택지를 줄마다 하나씩 그린다. 필요한 줄 수 */
  lines(w) {
    const total = this.options.reduce((s, o) => s + textWidth(o.label) + 6, 0);
    return total <= w ? 1 : this.options.length;
  }

  renderLines(scr, x, y, w, focused) {
    if (this.lines(w) === 1) {
      return this.render(scr, x, y, w, focused);
    }
    this.options.forEach((o, i) => {
      const on = i === this.index;
      if (y + i >= scr.rows - 1) {
        return;
      }
      scr.text(x, y + i, `${on ? '(*)' : '( )'} ${o.label}`, on ? (focused ? 'focus' : 'bold') : '', x + w);
    });
    return focused ? x : null;
  }
}

/** 켜고 끄기 (Space · Enter) */
class Check {
  constructor(o) {
    this.type = 'check';
    this.key = o.key;
    this.label = o.label;
    this.text = o.text || '';
    this.checked = !!o.value;
    this.show = o.show || (() => true);
  }

  get value() {
    return this.checked;
  }

  handle(k) {
    if (k.text === ' ' || k.name === 'left' || k.name === 'right') {
      this.checked = !this.checked;
      return true;
    }
    return false;
  }

  render(scr, x, y, w, focused) {
    scr.text(x, y, `[${this.checked ? 'x' : ' '}] ${this.text}`, focused ? 'focus' : '', x + w);
    return focused ? x + 1 : null;
  }
}

/** 링크 줄. 값은 없고 Enter 로 action 을 실행한다(버튼의 action 과 같은 형식). 이름 칸 없이 값 자리에 그린다 */
class Link {
  constructor(o) {
    this.type = 'link';
    this.key = o.key;
    this.label = '';
    this.text = o.text;
    this.action = o.action;
    this.show = o.show || (() => true);
  }

  handle() {
    return false;
  }

  render(scr, x, y, w, focused) {
    scr.text(x, y, fit(this.text, w), focused ? 'focus' : 'link', x + w);
    return null;
  }
}

/**
 * 양식 하나를 띄우고 끝날 때까지 기다린다
 * @param {object} o title · items(Field · Choice · Check · Link) · buttons([{label, action}]) · info(처음 안내 줄) · help
 *   action(form) 은 {done: 값} (양식을 닫고 그 값을 돌려줌) · {message: [{text, style}]} (안내를 바꾸고 계속) 를 돌려준다(Promise 가능)
 * @return {Promise<any>} 취소(Esc · Ctrl+C)면 null
 */
function runForm(o, term = new Terminal()) {
  return new Promise((resolve, reject) => {
    const form = {
      items: o.items,
      buttons: o.buttons,
      message: o.info || [],
      focus: 0,
      top: 0,
      focusOffset: 0,
      resized: false,
      wide: null,
      busy: false,
    };
    const focusables = () => form.items.filter((it) => it.show()).concat(form.buttons);
    const focusIndexOf = (it) => focusables().indexOf(it);
    let current = focusables()[0];
    // 처음 커서: o.start 칸, 없으면 비어 있는 첫 칸, 모두 채워져 있으면 첫 칸
    const start = o.items.find((it) => it.key === o.start && it.show());
    const empty = o.items.find((it) => it.type === 'field' && it.show() && !it.value);
    current = start || empty || current;

    let pending = false;
    let finished = false;
    const finish = (value) => {
      if (finished) {
        return;
      }
      finished = true;
      term.stop();
      resolve(value);
    };

    function draw() {
      pending = false;
      if (finished) {
        return;
      }
      const scr = term.screen;
      scr.clear();
      const W = scr.cols;
      const H = scr.rows;
      if (scr.tooSmall) {
        // 너무 작으면 양식 대신 안내만. 키 입력은 그대로 받는다(Esc 취소 등)
        const lines = wrap(`창이 작음. ${MIN_COLS}x${MIN_ROWS} 이상으로 늘리기 (지금 ${W}x${H}). Esc 취소`, Math.max(1, W - 1));
        lines.slice(0, H).forEach((l, i) => scr.text(0, i, l, i === 0 ? 'warn' : ''));
        scr.setCursor(null);
        scr.flush();
        return;
      }
      // 제목 줄 · 아래 도움말 줄
      scr.fill(0, 0, W, 'title');
      scr.text(1, 0, fit(o.title, W - 2), 'title');
      const help = o.help || 'Tab 다음  Shift+Tab 이전  Enter 확인  Esc 취소';
      scr.text(1, H - 1, fit(help, W - 3), 'dim');

      // 칸 배치. 넓으면 이름 칸 옆에 값, 좁으면 이름 아래 줄에 값
      const shown = form.items.filter((it) => it.show());
      const labelW = Math.max(...shown.map((it) => textWidth(it.label)), 4) + 2;
      // 넓음/좁음 경계에서 배치가 오가지 않게 2칸 여유(이전 배치를 유지)
      const need = labelW + 30;
      const wide = form.wide === null ? W >= need : form.wide ? W >= need - 1 : W >= need + 1;
      if (form.wide !== null && form.wide !== wide) {
        form.resized = true;
      }
      form.wide = wide;
      const valX = wide ? 2 + labelW : 4;
      const valW = Math.max(8, W - valX - 2);
      const rows = [];
      shown.forEach((it) => {
        const n = it.type === 'choice' ? it.lines(valW) : 1;
        if (wide) {
          rows.push({ it, label: true, value: true, n });
          for (let i = 1; i < n; i++) {
            rows.push({ it, pad: true });
          }
        } else {
          // 이름이 없는 줄(링크)은 이름 줄을 두지 않는다
          if (it.label) {
            rows.push({ it, label: true });
          }
          rows.push({ it, value: true, n });
          for (let i = 1; i < n; i++) {
            rows.push({ it, pad: true });
          }
        }
        if (wide) {
          rows.push({ gap: true, small: true });
        }
      });
      rows.push({ gap: true });
      rows.push({ buttons: true });
      rows.push({ gap: true });
      const msgLines = [];
      form.message.forEach((m) => wrap(m.text, W - 4).forEach((l) => msgLines.push({ text: l, style: m.style || '' })));
      msgLines.forEach((m) => rows.push({ msg: m }));

      // 세로 밀기: 지금 칸이 보이게
      const viewTop = 2;
      const viewH = H - 3;
      const focusRow = rows.findIndex((r) => (r.it === current && (r.value || (wide && r.label))) || (r.buttons && form.buttons.includes(current)));
      if (form.resized) {
        // 크기가 바뀌면 지금 칸이 화면에서 있던 자리(위에서 몇째 줄)를 되도록 유지
        form.resized = false;
        form.top = focusRow - Math.min(form.focusOffset, Math.max(0, viewH - 2));
      }
      if (focusRow < form.top) {
        form.top = Math.max(0, focusRow - 1);
      } else if (focusRow >= form.top + viewH) {
        form.top = focusRow - viewH + 2;
      }
      form.top = Math.max(0, Math.min(form.top, Math.max(0, rows.length - viewH)));
      form.focusOffset = Math.max(0, focusRow - form.top);
      // 버튼 줄에 포커스가 없으면 안내 줄이 보이게 가능한 한 아래까지
      let cursor = null;
      for (let i = 0; i < viewH && form.top + i < rows.length; i++) {
        const r = rows[form.top + i];
        const y = viewTop + i;
        if (r.label) {
          const focused = r.it === current;
          scr.text(2, y, fit(r.it.label, labelW), focused ? 'label' : 'bold');
        }
        if (r.value) {
          const focused = r.it === current;
          const cx = r.it.type === 'choice'
            ? r.it.renderLines(scr, valX, y, valW, focused)
            : r.it.render(scr, valX, y, valW, focused);
          if (cx !== null) {
            cursor = { x: cx, y };
          }
        }
        if (r.buttons) {
          let bx = 2;
          form.buttons.forEach((b) => {
            const focused = b === current;
            const label = `[ ${b.label} ]`;
            bx = scr.text(bx, y, label, focused ? 'focus' : 'bold') + 2;
            if (focused) {
              cursor = null;
            }
          });
        }
        if (r.msg) {
          scr.text(2, y, r.msg.text, r.msg.style);
        }
      }
      if (form.top > 0) {
        scr.text(W - 3, 1, '^', 'dim');
      }
      if (form.top + viewH < rows.length) {
        scr.text(W - 3, H - 2, 'v', 'dim');
      }
      scr.setCursor(cursor ? cursor.x : null, cursor ? cursor.y : null);
      scr.flush();
    }

    // 여러 키가 한꺼번에 와도 한 번만 그림
    const invalidate = () => {
      if (!pending) {
        pending = true;
        setImmediate(draw);
      }
    };

    const move = (d) => {
      const list = focusables();
      const i = list.indexOf(current);
      current = list[(i + d + list.length) % list.length];
    };

    const activate = async (b) => {
      if (form.busy) {
        return;
      }
      form.busy = true;
      try {
        const r = await b.action(form);
        if (r && Object.prototype.hasOwnProperty.call(r, 'done')) {
          finish(r.done);
          return;
        }
        if (r && r.message) {
          form.message = r.message;
        }
        if (r && r.focus) {
          const it = form.items.find((x) => x.key === r.focus);
          if (it && it.show()) {
            current = it;
          }
        }
      } catch (e) {
        form.message = [{ text: `오류: ${e.message}`, style: 'err' }];
      } finally {
        form.busy = false;
      }
      invalidate();
    };

    term.onKey = (k) => {
      if (finished) {
        return;
      }
      if (k.name === 'ctrl-c' || k.name === 'escape') {
        finish(null);
        return;
      }
      if (k.name === 'ctrl-l') {
        term.screen.front = null;
        invalidate();
        return;
      }
      if (k.name === 'ctrl-s') {
        activate(form.buttons[0]);
        return;
      }
      if (k.name === 'tab' || k.name === 'down') {
        move(1);
      } else if (k.name === 'shift-tab' || k.name === 'up') {
        move(-1);
      } else if (k.name === 'enter') {
        if (form.buttons.includes(current)) {
          activate(current);
          return;
        }
        if (current.type === 'link') {
          activate(current);
          return;
        }
        if (current.type === 'check') {
          current.checked = !current.checked;
        } else {
          // 마지막 입력 칸에서 Enter 면 첫 버튼(저장), 아니면 다음 칸
          const list = focusables();
          const next = list[list.indexOf(current) + 1];
          if (form.buttons.includes(next)) {
            activate(form.buttons[0]);
            return;
          }
          move(1);
        }
      } else if (form.buttons.includes(current)) {
        if (k.name === 'left' || k.name === 'right') {
          const i = form.buttons.indexOf(current);
          current = form.buttons[(i + (k.name === 'left' ? -1 : 1) + form.buttons.length) % form.buttons.length];
        }
      } else if (k.text !== undefined || k.paste !== undefined) {
        if (current.type === 'field') {
          current.insert(k.text !== undefined ? k.text : k.paste);
        } else {
          current.handle(k);
        }
      } else {
        current.handle(k);
      }
      // 보이지 않게 된 칸에 포커스가 남지 않게
      if (focusIndexOf(current) < 0) {
        current = focusables()[0];
      }
      invalidate();
    };
    term.onResize = () => {
      form.resized = true;
      invalidate();
    };

    try {
      term.start();
    } catch (e) {
      reject(e);
      return;
    }
    term.measure().then(draw, draw);
  });
}

module.exports = { Field, Choice, Check, Link, runForm };
