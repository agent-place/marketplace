'use strict';
// 터미널 화면 · 키 입력 (외부 모듈 없음).
// 화면: 두 벌의 칸 버퍼(앞 = 터미널에 그려진 것, 뒤 = 이번에 그릴 것)를 두고, 한 화면을 뒤 버퍼에 다 그린 뒤
//   달라진 칸만 골라 한 번의 write 로 내보낸다(이중 버퍼). 그리는 동안 커서를 숨기고, 터미널이 지원하면
//   동기화 출력 모드(DEC 2026)로 감싸 반쯤 그린 화면이 보이지 않게 한다. 화면 전체 지우기(2J)는 쓰지 않는다:
//   크기가 바뀌면 줄마다 처음부터 모든 칸을 덮어쓰고 줄 끝을 지워(EL) 지웠다 그리는 깜박임이 없다.
//   크기 변경 신호(resize · SIGWINCH)가 몰려오면 바로 한 번 그리고, 신호가 멎은 뒤 마지막 크기로 한 번 더 그린다.
//   넓은 글자(한글 등)는 앞 칸 + 이어지는 칸 두 칸을 차지한다. 이어지는 칸부터 쓰지 않고, 넓은 글자의 반쪽만 덮이면
//   남은 반쪽을 공백으로 바꿔 화면이 밀리지 않게 한다. 마지막 줄 마지막 칸은 쓰지 않는다(일부 터미널이 화면을 올림).
// 키: 원시 모드 입력을 UTF-8 로 끊김 없이 풀고(StringDecoder), 방향키 · Home · End · Delete · Shift+Tab ·
//   Ctrl+화살표 등 제어 순서를 해석한다. 붙여 넣기는 bracketed paste 로 한 덩어리로 받는다. Esc 단독 키는
//   뒤따르는 바이트가 없을 때만(짧게 기다림) Esc 로 본다. 입력은 NFC 로 합쳐 조합형 한글도 완성형으로 다룬다.
const { StringDecoder } = require('string_decoder');
const { graphemes, graphemeWidth, setAmbiguousWide } = require('./width');

const ESC = '\x1b';
const CSI = '\x1b[';

// 칸 스타일 → SGR. 화면 틀에만 쓰므로 몇 가지만 둔다
const STYLES = {
  '': '0',
  bold: '0;1',
  dim: '0;2',
  rev: '0;7',
  under: '0;4',
  link: '0;4;36',
  label: '0;1;36',
  focus: '0;1;7',
  field: '0;4',
  fieldFocus: '0;4;1',
  ok: '0;32',
  warn: '0;33',
  err: '0;1;31',
  title: '0;1;7',
  key: '0;1',
};

// 양식을 그릴 수 있는 가장 작은 크기. 이보다 작으면 양식 대신 안내만 그린다
const MIN_COLS = 20;
const MIN_ROWS = 8;

class Screen {
  constructor(out) {
    this.out = out;
    this.cols = 0;
    this.rows = 0;
    this.front = null;
    this.back = null;
    this.cursor = null;
    this.resize();
  }

  /**
   * 터미널 크기를 다시 읽고 두 버퍼를 새로 만든다. 다음 그리기는 모든 칸을 덮어쓴다.
   * 크기는 가능하면 터미널에 직접 묻는다(getWindowSize). columns · rows 값은 신호보다 늦게 바뀔 수 있다
   * @return {boolean} 크기가 바뀌었으면 true
   */
  resize() {
    let size = null;
    try {
      size = typeof this.out.getWindowSize === 'function' ? this.out.getWindowSize() : null;
    } catch (e) {
      size = null;
    }
    const cols = Math.max(1, (size && size[0]) || this.out.columns || 80);
    const rows = Math.max(1, (size && size[1]) || this.out.rows || 24);
    const changed = cols !== this.cols || rows !== this.rows;
    this.cols = cols;
    this.rows = rows;
    this.back = this.blank();
    this.front = null;
    return changed;
  }

  /** 양식을 그리기에 너무 작은지 */
  get tooSmall() {
    return this.cols < MIN_COLS || this.rows < MIN_ROWS;
  }

  blank() {
    const rows = [];
    for (let y = 0; y < this.rows; y++) {
      const row = [];
      for (let x = 0; x < this.cols; x++) {
        row.push({ ch: ' ', w: 1, s: '' });
      }
      rows.push(row);
    }
    return rows;
  }

  /** 뒤 버퍼를 비운다(한 화면을 그리기 시작할 때) */
  clear() {
    this.back = this.blank();
    this.cursor = null;
  }

  /** 넓은 글자의 반쪽이 덮이면 나머지 반쪽을 공백으로 */
  breakWide(row, x) {
    const c = row[x];
    if (!c) {
      return;
    }
    if (c.w === 0 && x > 0 && row[x - 1].w === 2) {
      row[x - 1] = { ch: ' ', w: 1, s: row[x - 1].s };
    }
    if (c.w === 2 && row[x + 1]) {
      row[x + 1] = { ch: ' ', w: 1, s: row[x + 1].s };
    }
  }

  /**
   * (x, y) 에서 글을 쓴다. maxX(칸) 을 넘는 글자는 쓰지 않는다
   * @return {number} 쓴 뒤의 x
   */
  text(x, y, str, style = '', maxX = this.cols) {
    if (y < 0 || y >= this.rows) {
      return x;
    }
    const row = this.back[y];
    const limit = Math.min(maxX, y === this.rows - 1 ? this.cols - 1 : this.cols);
    for (const g of graphemes(str)) {
      let ch = g;
      let w = graphemeWidth(g);
      if (w === 0) {
        // 제어 문자는 ? 로, 결합 문자만 있는 글자는 앞 칸에 붙임
        if (/^[\x00-\x1f\x7f-\x9f]$/.test(g)) {
          ch = '?';
          w = 1;
        } else {
          const px = x - 1;
          if (px >= 0 && row[px].w === 0 && px > 0) {
            row[px - 1].ch += g;
          } else if (px >= 0) {
            row[px].ch += g;
          }
          continue;
        }
      }
      if (x + w > limit) {
        // 넓은 글자가 끝 칸에 걸리면 그 칸을 공백으로 채움
        if (x < limit) {
          this.breakWide(row, x);
          row[x] = { ch: ' ', w: 1, s: style };
          x++;
        }
        break;
      }
      if (x < 0) {
        x += w;
        continue;
      }
      this.breakWide(row, x);
      if (w === 2) {
        this.breakWide(row, x + 1);
      }
      row[x] = { ch, w, s: style };
      if (w === 2) {
        row[x + 1] = { ch: '', w: 0, s: style };
      }
      x += w;
    }
    return x;
  }

  /** (x, y) 부터 n 칸을 스타일 공백으로 채움 */
  fill(x, y, n, style = '') {
    return this.text(x, y, ' '.repeat(Math.max(0, n)), style, x + n);
  }

  /** 그린 뒤 둘 커서 위치. null 이면 숨김 */
  setCursor(x, y) {
    this.cursor = x === null ? null : { x, y };
  }

  /** 뒤 버퍼와 앞 버퍼의 다른 칸만 내보낸다 */
  flush() {
    const parts = [`${CSI}?2026h`, `${CSI}?25l`];
    if (!this.front) {
      this.repaint(parts);
    } else {
      this.diff(parts);
    }
    parts.push(`${CSI}0m`);
    if (this.cursor && this.cursor.y < this.rows) {
      parts.push(`${CSI}${this.cursor.y + 1};${Math.min(this.cursor.x, this.cols - 1) + 1}H${CSI}?25h`);
    }
    parts.push(`${CSI}?2026l`);
    this.out.write(parts.join(''));
    this.front = this.back;
    this.back = this.blank();
  }

  /** 모든 줄을 처음부터 덮어쓰고 줄 끝을 지운다(크기가 바뀐 뒤 · 처음 · Ctrl+L). 화면을 먼저 지우지 않아 깜박이지 않는다 */
  repaint(parts) {
    for (let y = 0; y < this.rows; y++) {
      const row = this.back[y];
      let end = this.cols;
      while (end > 0 && row[end - 1].ch === ' ' && row[end - 1].s === '') {
        end--;
      }
      parts.push(`${CSI}${y + 1};1H`);
      let cs = null;
      for (let x = 0; x < end; x++) {
        const c = row[x];
        if (c.w === 0) {
          continue;
        }
        if (cs !== c.s) {
          parts.push(`${CSI}${STYLES[c.s] || '0'}m`);
          cs = c.s;
        }
        parts.push(c.ch);
      }
      parts.push(`${CSI}0m${CSI}K`);
    }
  }

  /** 앞 버퍼와 다른 칸만 쓴다 */
  diff(parts) {
    let cx = -1;
    let cy = -1;
    let cs = null;
    for (let y = 0; y < this.rows; y++) {
      const b = this.back[y];
      const f = this.front[y];
      for (let x = 0; x < this.cols; x++) {
        let c = b[x];
        if (f[x].ch === c.ch && f[x].w === c.w && f[x].s === c.s) {
          continue;
        }
        let px = x;
        if (c.w === 0) {
          // 이어지는 칸이 바뀌었으면 앞 칸(넓은 글자)부터 다시 씀
          if (px > 0 && b[px - 1].w === 2) {
            px -= 1;
            c = b[px];
          } else {
            continue;
          }
        }
        if (cy !== y || cx !== px) {
          parts.push(`${CSI}${y + 1};${px + 1}H`);
        }
        if (cs !== c.s) {
          parts.push(`${CSI}${STYLES[c.s] || '0'}m`);
          cs = c.s;
        }
        parts.push(c.ch);
        cx = px + c.w;
        cy = y;
        x = px + c.w - 1;
      }
    }
  }
}

// 제어 순서 끝 글자 → 키 이름
const CSI_KEYS = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', Z: 'shift-tab' };
const TILDE_KEYS = { 1: 'home', 2: 'insert', 3: 'delete', 4: 'end', 5: 'pageup', 6: 'pagedown', 7: 'home', 8: 'end' };
const CTRL = {
  '\x01': 'ctrl-a', '\x02': 'left', '\x03': 'ctrl-c', '\x04': 'ctrl-d', '\x05': 'ctrl-e', '\x06': 'right',
  '\x0b': 'ctrl-k', '\x0c': 'ctrl-l', '\x0e': 'down', '\x10': 'up', '\x13': 'ctrl-s', '\x15': 'ctrl-u',
  '\x17': 'ctrl-w', '\x7f': 'backspace', '\b': 'backspace', '\t': 'tab', '\r': 'enter', '\n': 'enter',
};

/**
 * 원시 입력 바이트를 키 이벤트로 바꾼다. onKey({name}) · onKey({text}) · onKey({paste}) · onKey({cpr: [row, col]})
 */
class KeyReader {
  constructor(onKey, escWait = 40) {
    this.onKey = onKey;
    this.escWait = escWait;
    this.decoder = new StringDecoder('utf8');
    this.buf = '';
    this.paste = null;
    this.timer = null;
  }

  feed(data) {
    this.buf += typeof data === 'string' ? data : this.decoder.write(data);
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.parse(false);
  }

  /** Esc 로 시작하는 덜 받은 순서가 남았으면 잠시 기다렸다가 그대로 처리 */
  parse(flush) {
    let text = '';
    const emitText = () => {
      if (text) {
        this.onKey({ text: text.normalize('NFC') });
        text = '';
      }
    };
    while (this.buf.length) {
      if (this.paste !== null) {
        const end = this.buf.indexOf(`${CSI}201~`);
        if (end < 0) {
          // 끝 표시(ESC[201~)가 두 덩어리에 걸쳐 올 수 있어 끝 5글자는 남겨 둠
          const keep = Math.min(5, this.buf.length);
          this.paste += this.buf.slice(0, this.buf.length - keep);
          this.buf = this.buf.slice(this.buf.length - keep);
          break;
        }
        this.paste += this.buf.slice(0, end);
        this.buf = this.buf.slice(end + 6);
        this.onKey({ paste: this.paste.normalize('NFC') });
        this.paste = null;
        continue;
      }
      const c = this.buf[0];
      if (c === ESC) {
        emitText();
        if (this.buf.startsWith(`${CSI}200~`)) {
          this.buf = this.buf.slice(6);
          this.paste = '';
          continue;
        }
        let m = this.buf.match(/^\x1b\[(\d+);(\d+)R/);
        if (m) {
          this.buf = this.buf.slice(m[0].length);
          this.onKey({ cpr: [Number(m[1]), Number(m[2])] });
          continue;
        }
        m = this.buf.match(/^\x1b\[([0-9;?>]*)([A-Za-z~])/);
        if (m) {
          this.buf = this.buf.slice(m[0].length);
          const params = m[1].split(';');
          const mod = Number(params[1] || 1) - 1;
          let name = m[2] === '~' ? TILDE_KEYS[params[0]] : CSI_KEYS[m[2]];
          if (name && (mod & 4) && (name === 'left' || name === 'right')) {
            name = `word-${name}`;
          }
          if (name) {
            this.onKey({ name });
          }
          continue;
        }
        m = this.buf.match(/^\x1bO([A-Za-z])/);
        if (m) {
          this.buf = this.buf.slice(m[0].length);
          if (CSI_KEYS[m[1]]) {
            this.onKey({ name: CSI_KEYS[m[1]] });
          }
          continue;
        }
        if (this.buf.length === 1 || /^\x1b(\[[0-9;]*|O)$/.test(this.buf)) {
          if (!flush) {
            // 순서의 나머지가 곧 올 수 있으니 기다림. 오지 않으면 Esc 로 처리
            this.timer = setTimeout(() => {
              this.timer = null;
              this.parse(true);
            }, this.escWait);
            return;
          }
          this.buf = this.buf.slice(1);
          this.onKey({ name: 'escape' });
          continue;
        }
        // Alt+글자: Alt+b · Alt+f 는 단어 이동, 나머지는 버림
        const alt = this.buf[1];
        this.buf = this.buf.slice(2);
        if (alt === 'b') {
          this.onKey({ name: 'word-left' });
        } else if (alt === 'f') {
          this.onKey({ name: 'word-right' });
        } else if (alt === '\x7f') {
          this.onKey({ name: 'ctrl-w' });
        }
        continue;
      }
      if (CTRL[c]) {
        emitText();
        // Windows 식 줄 끝(\r\n)은 Enter 하나
        this.buf = this.buf.slice(c === '\r' && this.buf[1] === '\n' ? 2 : 1);
        this.onKey({ name: CTRL[c] });
        continue;
      }
      if (c < ' ') {
        this.buf = this.buf.slice(1);
        continue;
      }
      text += c;
      this.buf = this.buf.slice(1);
    }
    emitText();
  }
}

/**
 * 터미널을 TUI 상태로 바꾸고, 끝나면(정상 종료 · Ctrl+C · 예외 · 시그널) 원래대로 돌린다
 * 대체 화면(스크롤 기록을 더럽히지 않음) · 원시 모드 · bracketed paste · 커서 숨김
 */
class Terminal {
  constructor(input = process.stdin, output = process.stdout) {
    this.input = input;
    this.output = output;
    this.screen = null;
    this.active = false;
    this.listeners = [];
    this.onKey = null;
    this.onResize = null;
    this.reader = new KeyReader((k) => this.dispatch(k));
    this.cprWaiters = [];
    this.resizeTimer = null;
    this.settleMs = 60;
  }

  dispatch(k) {
    if (k.cpr) {
      const w = this.cprWaiters.shift();
      if (w) {
        w(k.cpr);
      }
      return;
    }
    if (this.onKey) {
      this.onKey(k);
    }
  }

  start() {
    if (!this.input.isTTY || !this.output.isTTY) {
      throw new Error('터미널이 아님 (TTY 필요)');
    }
    this.active = true;
    this.input.setRawMode(true);
    this.input.resume();
    const onData = (d) => this.reader.feed(d);
    this.input.on('data', onData);
    this.listeners.push(() => this.input.removeListener('data', onData));
    // 크기 변경: 신호마다 바로 다시 그리고(창을 끄는 동안에도 따라감), 신호가 멎으면 마지막 크기로 한 번 더 그린다
    // (터미널이 줄을 다시 배치하며 남긴 찌꺼기 · 늦게 바뀐 크기 값을 바로잡음)
    const onResize = () => {
      if (!this.active) {
        return;
      }
      this.screen.resize();
      if (this.onResize) {
        this.onResize();
      }
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        this.resizeTimer = null;
        if (!this.active) {
          return;
        }
        this.screen.resize();
        if (this.onResize) {
          this.onResize();
        }
      }, this.settleMs);
    };
    this.output.on('resize', onResize);
    process.on('SIGWINCH', onResize);
    this.listeners.push(() => {
      this.output.removeListener('resize', onResize);
      process.removeListener('SIGWINCH', onResize);
      clearTimeout(this.resizeTimer);
    });
    const restore = () => this.stop();
    const onSignal = () => {
      this.stop();
      process.exit(130);
    };
    process.on('exit', restore);
    process.on('SIGTERM', onSignal);
    process.on('SIGHUP', onSignal);
    this.listeners.push(() => {
      process.removeListener('exit', restore);
      process.removeListener('SIGTERM', onSignal);
      process.removeListener('SIGHUP', onSignal);
    });
    // 대체 화면 · 커서 숨김 · bracketed paste · 자동 줄바꿈 끔
    this.output.write(`${CSI}?1049h${CSI}?25l${CSI}?2004h${CSI}?7l${CSI}0m${CSI}H${CSI}2J`);
    this.screen = new Screen(this.output);
  }

  /** 커서 위치 응답(CPR)을 기다림. 응답이 없으면 null */
  queryCursor(timeout = 300) {
    return new Promise((resolve) => {
      let done = false;
      const t = setTimeout(() => {
        if (!done) {
          done = true;
          this.cprWaiters = this.cprWaiters.filter((w) => w !== waiter);
          resolve(null);
        }
      }, timeout);
      const waiter = (pos) => {
        if (!done) {
          done = true;
          clearTimeout(t);
          resolve(pos);
        }
      };
      this.cprWaiters.push(waiter);
      this.output.write(`${CSI}6n`);
    });
  }

  /**
   * 애매한 폭 문자(·)가 이 터미널에서 몇 칸인지 잰다. 대체 화면 왼쪽 위에 써 보고 커서 위치를 묻는다.
   * 응답이 없으면(터미널이 CPR 을 모름) 1칸으로 둔다
   */
  async measure() {
    this.output.write(`${CSI}1;1H·`);
    const pos = await this.queryCursor();
    if (pos) {
      setAmbiguousWide(pos[1] === 3);
    }
    this.output.write(`${CSI}1;1H${CSI}2K`);
    this.screen.front = null;
  }

  stop() {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.listeners.splice(0).forEach((f) => f());
    try {
      this.output.write(`${CSI}0m${CSI}?2004l${CSI}?7h${CSI}?25h${CSI}?1049l`);
    } catch (e) {
      // 출력이 이미 닫혔으면 무시
    }
    try {
      this.input.setRawMode(false);
    } catch (e) {
      // 무시
    }
    this.input.pause();
  }
}

module.exports = { Screen, KeyReader, Terminal, STYLES, MIN_COLS, MIN_ROWS };
