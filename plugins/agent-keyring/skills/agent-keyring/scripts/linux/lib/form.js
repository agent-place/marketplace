'use strict';
// 입력 양식(TUI). 칸 · 선택 · 체크 · 링크 · 안내 줄 · 버튼을 세로로 두고 Tab 으로 옮겨 다닌다(안내 줄에는 커서가 가지 않음).
// 탭 머리줄(Tabs)이 있으면 칸 묶음(o.groups) 가운데 고른 탭의 묶음만 그린다. 탭은 커서가 머리줄에 있을 때 ←/→ 로 바꾼다(입력 칸 안의 커서 이동과 겹치지 않게).
// 그리기는 term.js 의 Screen(이중 버퍼)에 맡기고, 키 입력이 여러 개 몰려 와도(붙여 넣기 · 빠른 입력) 한 틱에 한 번만 그린다.
// 넓은 터미널은 "이름  [값]" 한 줄, 좁은 터미널(휴대폰 Termux 세로 화면 등)은 이름 줄 아래에 값 줄을 둔다.
// 칸이 화면보다 많으면 지금 칸이 보이게 위아래로 밀어 그린다. 터미널 커서를 입력 위치에 두어 한글 입력기의
// 조합 중 글자가 그 자리에 보이게 한다. 이 파일의 문구(기본 도움말 · 작은 창 안내 · 오류 머리말)는 창 언어(lib/i18n.js tr)로.
// 이름 칸 너비는 지금 언어의 칸 이름 가운데 가장 긴 것으로 잰다(영문 "Confirm password" 등은 한글보다 길다)
const { graphemes, graphemeWidth, textWidth, fit, wrap } = require('./width');
const { Terminal, MIN_COLS, MIN_ROWS } = require('./term');
const { tr } = require('./i18n');

/**
 * 입력 칸. secret 이면 글자마다 * 로 보인다. rows 를 주면 그 줄 수만큼 높이를 두고 글을 줄 바꿔 보인다(값은 한 줄).
 * digits 면 숫자(0-9)만 받는다(다른 글자는 입력 · 붙여 넣기에서 버림)
 */
class Field {
  constructor(o) {
    this.type = 'field';
    this.key = o.key;
    this.label = o.label;
    this.rows = o.secret ? 1 : Math.max(1, o.rows || 1);
    this.top = 0;
    this.secret = !!o.secret;
    this.multiline = !!o.secret;
    this.digits = !!o.digits;
    this.placeholder = o.placeholder || '';
    this.show = o.show || (() => true);
    // 커서가 이 칸을 떠날 때 부를 함수(값을 보고 다른 칸을 보이거나 숨길 때)
    this.onLeave = o.onLeave || null;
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
    this.top = 0;
  }

  /** 넣은 글. 암호가 아닌 칸은 줄바꿈 · 탭을 공백으로, 다른 제어 문자는 버림 */
  insert(text) {
    let t = String(text);
    if (!this.multiline) {
      t = t.replace(/[\r\n\t]+/g, ' ');
    }
    t = t.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
    if (this.digits) {
      t = t.replace(/[^0-9]/g, '');
    }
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

  /** 차지하는 줄 수 */
  lines() {
    return this.rows;
  }

  /**
   * 여러 줄 칸을 그린다. 글자 단위로 너비 w-1 에서 줄을 바꾸고, 커서가 있는 줄이 보이게 세로로 민다.
   * 화면 맨 아래 줄(도움말)은 덮지 않는다
   * @return {{x: number, y: number}|number|null} 포커스가 있으면 커서 위치
   */
  renderLines(scr, x, y, w, focused) {
    if (this.rows === 1) {
      return this.render(scr, x, y, w, focused);
    }
    const style = focused ? 'fieldFocus' : 'field';
    const rows = Math.max(1, Math.min(this.rows, scr.rows - 1 - y));
    for (let i = 0; i < rows; i++) {
      scr.fill(x, y + i, w, style);
    }
    if (!this.g.length) {
      if (this.placeholder) {
        wrap(this.placeholder, w - 1).slice(0, rows).forEach((l, i) => scr.text(x, y + i, l, focused ? 'fieldFocus' : 'dim', x + w));
      }
      return focused ? { x, y } : null;
    }
    // 줄마다 [시작, 끝) 글자 번호. 커서가 맨 끝이면 마지막 줄 뒤에 둔다
    const inner = w - 1;
    const spans = [];
    let start = 0;
    let lw = 0;
    this.g.forEach((ch, i) => {
      const gw = graphemeWidth(ch) || 1;
      if (lw + gw > inner && i > start) {
        spans.push([start, i]);
        start = i;
        lw = 0;
      }
      lw += gw;
    });
    spans.push([start, this.g.length]);
    let curLine = spans.findIndex(([a, b]) => this.cur >= a && this.cur < b);
    if (curLine < 0) {
      curLine = spans.length - 1;
    }
    if (curLine < this.top) {
      this.top = curLine;
    } else if (curLine >= this.top + rows) {
      this.top = curLine - rows + 1;
    }
    // 글이 줄어 아래가 비면 위로 당겨 칸 높이를 채운다(커서 줄은 그대로 보임)
    this.top = Math.max(0, Math.min(this.top, spans.length - rows));
    let cursor = null;
    for (let i = 0; i < rows && this.top + i < spans.length; i++) {
      const [a, b] = spans[this.top + i];
      let cx = x;
      for (let j = a; j < b; j++) {
        if (j === this.cur) {
          cursor = { x: cx, y: y + i };
        }
        cx = scr.text(cx, y + i, /^[\r\n\t]$/.test(this.g[j]) ? '~' : this.g[j], style, x + inner);
      }
      if (this.top + i === curLine && this.cur >= b) {
        cursor = { x: cx, y: y + i };
      }
    }
    if (this.top > 0) {
      scr.text(x + w - 1, y, '^', 'dim', x + w);
    }
    if (this.top + rows < spans.length) {
      scr.text(x + w - 1, y + rows - 1, 'v', 'dim', x + w);
    }
    return focused ? cursor : null;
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
    // 바뀐 뒤 부를 함수(선택). 다른 칸을 채우는 데 쓴다(잠금 사용 토글)
    this.onChange = o.onChange || null;
  }

  get value() {
    return this.checked;
  }

  handle(k) {
    if (k.text === ' ' || k.name === 'left' || k.name === 'right') {
      this.checked = !this.checked;
      if (this.onChange) {
        this.onChange(this);
      }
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
    // 이름 칸(선택). 없으면 이름 칸 없이 값 자리에 그린다
    this.label = o.label || '';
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

  /** 글이 값 칸보다 길면(영문 링크 글 · 좁은 터미널) 줄을 바꿔 보인다. 필요한 줄 수(3줄까지) */
  lines(w) {
    return Math.max(1, Math.min(3, wrap(this.text, w).length));
  }

  renderLines(scr, x, y, w, focused) {
    const n = this.lines(w);
    if (n === 1) {
      return this.render(scr, x, y, w, focused);
    }
    wrap(this.text, w).slice(0, n).forEach((l, i) => {
      if (y + i < scr.rows - 1) {
        scr.text(x, y + i, fit(l, w), focused ? 'focus' : 'link', x + w);
      }
    });
    return null;
  }
}

/**
 * 안내 줄(칸이 아님). 커서가 가지 않고 키를 받지 않는다. 이름 칸 없이 줄 왼쪽부터 그리고, 길면 줄을 바꾼다.
 * lines: [{text, style}] 또는 그것을 돌려주는 함수(그릴 때마다 부름)
 */
class Note {
  constructor(o) {
    this.type = 'note';
    this.key = o.key;
    this.label = '';
    this.source = o.lines;
    this.show = o.show || (() => true);
  }

  list() {
    return (typeof this.source === 'function' ? this.source() : this.source) || [];
  }

  handle() {
    return false;
  }

  /** 필요한 줄 수(너비 w 에서 줄을 바꾼 수) */
  lines(w) {
    return Math.max(1, this.list().reduce((n, m) => n + wrap(m.text, w).length, 0));
  }

  renderLines(scr, x, y, w) {
    let i = 0;
    this.list().forEach((m) => wrap(m.text, w).forEach((l) => {
      if (y + i < scr.rows - 1) {
        scr.text(x, y + i, l, m.style || '', x + w);
      }
      i++;
    }));
    return null;
  }
}

/**
 * 탭 머리줄. value 는 고른 탭의 번호(labels 의 위치). 커서가 이 줄에 있을 때 ←/→ 로 바꾼다(끝에서 처음으로 돈다).
 * runForm 은 o.groups[value] 의 칸만 그린다. 이름 칸 없이 줄 왼쪽부터 "Bitwarden │ [폴더]" 처럼 그린다
 */
class Tabs {
  constructor(o) {
    this.type = 'tabs';
    this.key = o.key;
    this.label = '';
    this.labels = o.labels;
    this.value = Math.max(0, Math.min(o.labels.length - 1, Number(o.value) || 0));
    this.show = () => true;
  }

  handle(k) {
    const n = this.labels.length;
    if (k.name === 'left') {
      this.value = (this.value + n - 1) % n;
      return true;
    }
    if (k.name === 'right') {
      this.value = (this.value + 1) % n;
      return true;
    }
    return false;
  }

  render(scr, x, y, w, focused) {
    let cx = x;
    this.labels.forEach((l, i) => {
      if (i > 0) {
        cx = scr.text(cx, y, ' │ ', 'dim', x + w);
      }
      const on = i === this.value;
      cx = scr.text(cx, y, on ? `[${l}]` : ` ${l} `, on ? (focused ? 'focus' : 'bold') : '', x + w);
    });
    return null;
  }
}

/**
 * 양식 하나를 띄우고 끝날 때까지 기다린다
 * @param {object} o title · items(Field · Choice · Check · Link · Note · Tabs) · buttons([{label, action, show, key}]) · info(처음 안내 줄) · help · start(처음 커서 칸 · 버튼 key)
 *   groups: 탭별 칸 묶음(items 에 Tabs 가 있을 때). items 다음에 groups[탭 번호] 의 칸을 그린다. 안내 줄 · 오류 칸은 탭마다 따로 둔다
 *   status: 칸과 버튼 사이에 그릴 상태 줄을 돌려주는 함수(선택)
 *   버튼의 show 가 false 를 돌려주면 그 버튼은 그리지 않는다(예: 연결된 탭에서만 보이는 해지)
 *   action(form) 은 {done: 값} (양식을 닫고 그 값을 돌려줌) · {message: [{text, style}], error: 칸 key, focus: 칸 key} (안내를 바꾸고 계속.
 *   error 칸의 이름은 빨갛게 그린다) 를 돌려준다(Promise 가능). 버튼 label 은 getter 로 탭마다 바꿀 수 있다(그릴 때마다 읽음).
 *   오래 걸리는 계산 전에는 form.notice([{text, style}]) 로 안내 줄을 바로 그린다
 *   칸이 화면보다 많아 안내 줄이 칸 영역 밖으로 밀리면 안내 줄을 도움말 줄 위에 고정하고 칸은 줄어든 칸 영역 안에만 그린다
 *   poll: {ms, fn(form)} 이면 ms 마다 fn 을 부른다(폰 응답 기다리기). 결과 형식은 action 과 같다({done} 이면 닫음, {message} 면 안내를 바꿈).
 *   action 이 실행 중이면 건너뛴다. 닫히면 멈춘다
 * @return {Promise<any>} 취소(Esc · Ctrl+C)면 null
 */
function runForm(o, term = new Terminal()) {
  return new Promise((resolve, reject) => {
    const tabs = o.items.find((it) => it.type === 'tabs') || null;
    const groups = tabs && o.groups ? o.groups : [];
    // 지금 그릴 칸: 공통 칸 + 고른 탭의 묶음. 모든 칸: 탭과 관계없이(이름 칸 너비 · 커서 칸 찾기용)
    const itemsNow = () => (tabs ? o.items.concat(groups[tabs.value] || []) : o.items);
    const allItems = () => o.items.concat(...groups);
    const buttonsNow = () => o.buttons.filter((b) => !b.show || b.show());
    // 안내 줄 · 오류 칸은 탭마다
    const tabKey = () => (tabs ? tabs.value : 0);
    const form = {
      messages: { [tabKey()]: o.info || [] },
      errors: {},
      focus: 0,
      top: 0,
      focusOffset: 0,
      resized: false,
      wide: null,
      busy: false,
    };
    // 안내 줄(Note)에는 커서가 가지 않는다
    const focusables = () => itemsNow().filter((it) => it.show() && it.type !== 'note').concat(buttonsNow());
    const focusIndexOf = (it) => focusables().indexOf(it);
    let current = focusables()[0];
    // 처음 커서: o.start 칸, 없으면 탭 머리줄, 없으면 비어 있는 첫 칸, 모두 채워져 있으면 첫 칸
    const start = itemsNow().find((it) => it.key === o.start && it.show()) || buttonsNow().find((b) => b.key && b.key === o.start);
    const empty = itemsNow().find((it) => it.type === 'field' && it.show() && !it.value);
    current = start || tabs || empty || current;
    // 커서를 옮긴다. 떠나는 칸에 onLeave 가 있으면 부른다
    const focusOn = (it) => {
      if (it === current) {
        return;
      }
      const from = current;
      current = it;
      if (from && from.onLeave) {
        from.onLeave(from);
      }
    };

    let pending = false;
    let finished = false;
    let pollTimer = null;
    const finish = (value) => {
      if (finished) {
        return;
      }
      finished = true;
      if (pollTimer) {
        clearInterval(pollTimer);
      }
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
        const lines = wrap(tr('창이 작음. {0}x{1} 이상으로 늘리기 (지금 {2}x{3}). Esc 취소', MIN_COLS, MIN_ROWS, W, H), Math.max(1, W - 1));
        lines.slice(0, H).forEach((l, i) => scr.text(0, i, l, i === 0 ? 'warn' : ''));
        scr.setCursor(null);
        scr.flush();
        return;
      }
      // 제목 줄 · 아래 도움말 줄
      scr.fill(0, 0, W, 'title');
      scr.text(1, 0, fit(o.title, W - 2), 'title');
      let help = o.help || (tabs ? tr('Tab 다음 칸  ←/→ 탭  Ctrl+S 저장  Esc 닫기') : tr('Tab 다음  Shift+Tab 이전  Enter 확인  Esc 취소'));
      if (tabs && !help.includes(tr('←/→ 탭'))) {
        help += `  ${tr('←/→ 탭')}`;
      }
      scr.text(1, H - 1, fit(help, W - 3), 'dim');

      // 칸 배치. 넓으면 이름 칸 옆에 값, 좁으면 이름 아래 줄에 값
      const shown = itemsNow().filter((it) => it.show());
      const buttons = buttonsNow();
      // 이름 칸 너비는 모든 탭의 칸으로 잰다(탭을 바꿔도 값 칸이 옮겨 가지 않게)
      const labelW = Math.max(...allItems().filter((it) => it.show()).map((it) => textWidth(it.label)), 4) + 2;
      // 넓음/좁음 경계에서 배치가 오가지 않게 2칸 여유(이전 배치를 유지)
      const need = labelW + 30;
      const wide = form.wide === null ? W >= need : form.wide ? W >= need - 1 : W >= need + 1;
      if (form.wide !== null && form.wide !== wide) {
        form.resized = true;
      }
      form.wide = wide;
      const valX = wide ? 2 + labelW : 4;
      const valW = Math.max(8, W - valX - 2);
      // 값 칸에 그릴 자리. 안내 줄은 줄 왼쪽부터 줄 끝까지.
      // 링크 글이 값 칸보다 길면(영문 링크 글 등) 넓은 배치에서는 줄 왼쪽부터 한 줄로, 그래도 넘치면 값 칸에서 줄을 바꾼다
      const span = (it) => (it.type === 'note' ? { x: 2, w: W - 4 } : it.type === 'link' && wide && textWidth(it.text) > valW && textWidth(it.text) <= W - 4 ? { x: 2, w: W - 4 } : { x: valX, w: valW });
      const rows = [];
      shown.forEach((it) => {
        const n = it.lines ? it.lines(span(it).w) : 1;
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
      const status = o.status ? o.status() : '';
      if (status) {
        if (!wide) {
          rows.push({ gap: true });
        }
        rows.push({ status });
      }
      rows.push({ gap: true });
      rows.push({ buttons: true });
      rows.push({ gap: true });
      const msgLines = [];
      (form.messages[tabKey()] || []).forEach((m) => wrap(m.text, W - 4).forEach((l) => msgLines.push({ text: l, style: m.style || '' })));
      // 칸이 화면보다 많아 안내 줄이 밀려 보이지 않을 수 있으면(잠금 탭 · 작은 터미널) 안내 줄을 도움말 줄 위에 고정한다.
      // 모두 들어가면 지금처럼 버튼 아래에 이어 그린다
      const pinned = msgLines.length > 0 && rows.length + msgLines.length > H - 3 && msgLines.length + 1 < (H - 3) / 2;
      if (!pinned) {
        msgLines.forEach((m) => rows.push({ msg: m }));
      }

      // 세로 밀기: 지금 칸이 보이게
      const viewTop = 2;
      const viewH = pinned ? H - 3 - msgLines.length - 1 : H - 3;
      const focusRow = rows.findIndex((r) => (r.it === current && (r.value || (wide && r.label))) || (r.buttons && buttons.includes(current)));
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
      if (pinned) {
        // 안내 줄을 고정하면 칸 영역이 줄어든다. 여러 줄 칸(메모)은 마지막 줄까지 보이게 밀고, 다 들어가지 않으면 첫 줄부터
        // (칸 안에서는 renderLines 가 커서 줄이 보이게 민다)
        let focusEnd = focusRow;
        rows.forEach((r, i) => {
          if (r.it && r.it === current) {
            focusEnd = i;
          }
        });
        if (focusRow >= 0 && focusEnd >= form.top + viewH) {
          form.top = Math.min(focusRow, focusEnd - viewH + 1);
        }
      }
      form.top = Math.max(0, Math.min(form.top, Math.max(0, rows.length - viewH)));
      form.focusOffset = Math.max(0, focusRow - form.top);
      // 버튼 줄에 포커스가 없으면 안내 줄이 보이게 가능한 한 아래까지
      let cursor = null;
      const errKey = form.errors[tabKey()] || '';
      // 안내 줄을 고정하면 칸은 칸 영역 안에만 그린다(여러 줄 칸 · 안내 줄 · 링크가 화면 행 수(rows)로 아래 끝을 정하므로 행 수를 줄인 화면을 넘김)
      const area = pinned ? Object.assign(Object.create(scr), { rows: viewTop + viewH + 1 }) : scr;
      for (let i = 0; i < viewH && form.top + i < rows.length; i++) {
        const r = rows[form.top + i];
        const y = viewTop + i;
        if (r.label) {
          const focused = r.it === current;
          scr.text(2, y, fit(r.it.label, labelW), r.it.key && r.it.key === errKey ? 'err' : focused ? 'label' : 'bold');
        }
        if (r.value) {
          const focused = r.it === current;
          // 탭 머리줄은 이름 칸 없이 줄 왼쪽부터
          // 여러 줄 칸(선택 · 메모)은 커서 위치를 {x, y} 로 돌려준다
          const cx = r.it.type === 'tabs'
            ? r.it.render(area, 2, y, W - 4, focused)
            : r.it.renderLines
              ? r.it.renderLines(area, span(r.it).x, y, span(r.it).w, focused)
              : r.it.render(area, valX, y, valW, focused);
          if (cx !== null) {
            cursor = typeof cx === 'object' ? cx : { x: cx, y };
          }
        }
        if (r.status) {
          scr.text(2, y, fit(r.status, W - 4), 'dim');
        }
        if (r.buttons) {
          let bx = 2;
          buttons.forEach((b) => {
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
      if (pinned) {
        // 칸 영역 아래 한 줄을 비우고 안내 줄
        msgLines.forEach((m, i) => scr.text(2, viewTop + viewH + 1 + i, fit(m.text, W - 4), m.style));
      }
      if (form.top + viewH < rows.length) {
        scr.text(W - 3, viewTop + viewH - 1, 'v', 'dim');
      }
      scr.setCursor(cursor ? cursor.x : null, cursor ? cursor.y : null);
      scr.flush();
    }

    // 오래 걸리는 action(PIN 확인의 Argon2 등)이 계산 전에 안내 줄을 바로 그릴 때. 오류 칸 표시는 지운다
    form.notice = (message) => {
      form.messages[tabKey()] = message;
      form.errors[tabKey()] = '';
      draw();
    };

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
      focusOn(list[(i + d + list.length) % list.length]);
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
          form.messages[tabKey()] = r.message;
          form.errors[tabKey()] = r.error || '';
        }
        if (r && r.focus) {
          const it = allItems().find((x) => x.key === r.focus);
          // 다른 탭의 칸이면 그 탭으로 바꾼다
          const g = groups.findIndex((list) => list.includes(it));
          if (it && g >= 0 && tabs) {
            tabs.value = g;
          }
          if (it && it.show()) {
            focusOn(it);
          }
        }
      } catch (e) {
        form.messages[tabKey()] = [{ text: tr('오류: {0}', tr(e.message)), style: 'err' }];
        form.errors[tabKey()] = '';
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
        activate(buttonsNow()[0]);
        return;
      }
      if (k.name === 'tab' || k.name === 'down') {
        move(1);
      } else if (k.name === 'shift-tab' || k.name === 'up') {
        move(-1);
      } else if (k.name === 'enter') {
        if (buttonsNow().includes(current)) {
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
          if (buttonsNow().includes(next)) {
            activate(buttonsNow()[0]);
            return;
          }
          move(1);
        }
      } else if (buttonsNow().includes(current)) {
        if (k.name === 'left' || k.name === 'right') {
          const bs = buttonsNow();
          const i = bs.indexOf(current);
          focusOn(bs[(i + (k.name === 'left' ? -1 : 1) + bs.length) % bs.length]);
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
        focusOn(focusables()[0]);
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
    if (o.poll && typeof o.poll.fn === 'function') {
      pollTimer = setInterval(async () => {
        if (finished || form.busy) {
          return;
        }
        form.busy = true;
        try {
          const r = await o.poll.fn(form);
          if (r && Object.prototype.hasOwnProperty.call(r, 'done')) {
            finish(r.done);
            return;
          }
          if (r && r.message) {
            form.messages[tabKey()] = r.message;
            form.errors[tabKey()] = r.error || '';
            invalidate();
          }
        } catch (e) {
          form.messages[tabKey()] = [{ text: tr('오류: {0}', tr(e.message)), style: 'err' }];
          invalidate();
        } finally {
          form.busy = false;
        }
      }, o.poll.ms || 500);
    }
    term.measure().then(draw, draw);
  });
}

module.exports = { Field, Choice, Check, Link, Note, Tabs, runForm };
