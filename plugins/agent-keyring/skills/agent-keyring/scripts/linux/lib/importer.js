'use strict';
// 평문 파일에 적힌 비밀 값을 저장소 keyring/<NAME> 항목으로 옮긴다. 값은 출력하지 않는다 (macOS import.sh · windows/import.ps1 과 같은 규칙)
//   대상: .env(.env.*) · ~/.netrc · ~/.pgpass · ~/.aws/credentials · ~/.git-credentials. 종류는 파일 이름으로 가른다
//   scan: 번호 · 제안 이름 · 사용자 이름 · 웹사이트 · 출처 · 값 길이 · 상태(새 항목 | 이미 있음)를 탭으로 구분
//   apply [--remove-source (--backup | --no-backup)] 번호[=이름] ...
// 종료 코드: 0 성공, 1 하나라도 실패 · 건너뜀, 2 사용법 오류
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('./common');

const SEP = '\x1f';

/** 이름 규칙(영문 대문자 · 숫자 · _)에 맞게 바꿈. 내부용 KS_ 로 시작하면 앞에 IMPORTED_ 를 붙임 */
function importName(s) {
  let v = String(s).toUpperCase().replace(/\*/g, 'ANY').replace(/[^A-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!v) {
    v = 'IMPORTED';
  }
  return v.startsWith('KS_') ? `IMPORTED_${v}` : v;
}

/** %XX 를 풀어 씀. 잘못된 조합이면 그대로 */
function urlDecode(s) {
  try {
    return decodeURIComponent(String(s).replace(/%(?![0-9A-Fa-f]{2})/g, '%25'));
  } catch (e) {
    return s;
  }
}

function shortPath(p) {
  const h = C.home();
  return p === h || p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
}

/** 파일의 줄들(끝의 \r 제거). 마지막 빈 줄은 뺌 */
function readLines(f) {
  const t = fs.readFileSync(f, 'utf8');
  const lines = t.split('\n');
  if (lines.length && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.map((l) => l.replace(/\r$/, ''));
}

class Importer {
  constructor() {
    this.c = [];
  }

  add(name, user, site, memo, val, file, line, rm, key) {
    this.c.push({ name, user, site, memo: Array.from(memo).slice(0, 256).join(''), val, file, line, rm, key: key || '' });
  }

  parseEnv(f) {
    const kv = {};
    const kl = {};
    const keys = [];
    readLines(f).forEach((line, idx) => {
      const m = line.match(/^\s*(export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!m) {
        return;
      }
      const key = m[2];
      let val = m[3];
      if (val.startsWith('"')) {
        let o = '';
        let esc = false;
        let closed = false;
        for (const ch of Array.from(val).slice(1)) {
          if (esc) {
            o += ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch;
            esc = false;
          } else if (ch === '\\') {
            esc = true;
          } else if (ch === '"') {
            closed = true;
            break;
          } else {
            o += ch;
          }
        }
        if (!closed) {
          return; // 여러 줄 값은 옮기지 않음
        }
        val = o;
      } else if (val.startsWith("'")) {
        val = val.slice(1);
        if (!val.includes("'")) {
          return;
        }
        val = val.slice(0, val.indexOf("'"));
      } else {
        val = val.replace(/\s#.*$/, '').replace(/\s+$/, '');
      }
      const k = key.toUpperCase();
      if (!(k in kv)) {
        keys.push(key);
      }
      kv[k] = val;
      kl[k] = idx + 1;
    });
    keys.forEach((key) => {
      const k = key.toUpperCase();
      const val = kv[k];
      if (!val || val.startsWith('$')) {
        return;
      }
      // URL 안에 사용자 이름 · 암호가 든 값 (DATABASE_URL=postgres://user:pw@host/db 등)
      const u = val.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^:/@]+):([^@/]*)@(.+)$/);
      if (u) {
        if (!u[3]) {
          return;
        }
        let base = k;
        for (const suf of ['_CONNECTION_STRING', '_URL', '_URI', '_DSN']) {
          if (base.endsWith(suf)) {
            base = base.slice(0, -suf.length);
            break;
          }
        }
        this.add(importName(base), urlDecode(u[2]), `${u[1]}://${u[4].split('?')[0]}`,
          `${shortPath(f)} 의 ${key} 에서 옮김 (URL 의 사용자 이름 · 암호)`, urlDecode(u[3]), f, kl[k], 'comment', key);
        return;
      }
      if (!/(PASS|PWD|SECRET|TOKEN|APIKEY|API_KEY|ACCESS_KEY|PRIVATE_KEY|AUTH|CREDENTIAL)/.test(k)) {
        return;
      }
      if (/_(URL|URI|HOST|ENDPOINT|DOMAIN|PATH|FILE|ID|USER|USERNAME|NAME|TYPE|MODE|ENABLED|METHOD|PROVIDER|PORT|TIMEOUT|EXPIRES|EXPIRY|TTL|LENGTH|HEADER|ALGORITHM)$/.test(k)) {
        return;
      }
      if (/^(true|false|yes|no|on|off|none|null)$/.test(val.toLowerCase()) || /^[0-9]+$/.test(val)) {
        return;
      }
      let base = k;
      for (const suf of ['_ACCESS_TOKEN', '_AUTH_TOKEN', '_API_TOKEN', '_SECRET_KEY', '_API_KEY', '_APIKEY', '_PASSWORD', '_PASSWD', '_SECRET', '_TOKEN', '_PASS', '_PWD', '_KEY']) {
        if (base.endsWith(suf) && base !== suf) {
          base = base.slice(0, -suf.length);
          break;
        }
      }
      let user = '';
      let site = '';
      for (const suf of ['_USER', '_USERNAME', '_LOGIN', '_EMAIL']) {
        if (kv[base + suf]) {
          user = kv[base + suf];
          break;
        }
      }
      for (const suf of ['_URL', '_BASE_URL', '_ENDPOINT', '_HOST', '_SERVER', '_DOMAIN']) {
        const v = kv[base + suf];
        if (v && !/:\/\/.*:.*@/.test(v)) {
          site = v;
          break;
        }
      }
      this.add(importName(base), user, site, `${shortPath(f)} 의 ${key} 에서 옮김`, val, f, kl[k], 'comment', key);
    });
  }

  parseNetrc(f) {
    const toks = [];
    let skip = false;
    readLines(f).forEach((line, idx) => {
      if (skip) {
        if (!line.trim()) {
          skip = false;
        }
        return;
      }
      for (const w of line.split(/\s+/).filter(Boolean)) {
        if (w === 'macdef') {
          skip = true;
          break;
        }
        toks.push([w, idx + 1]);
      }
    });
    let host = '';
    let user = '';
    let pw = '';
    let pwLine = 0;
    let expect = '';
    const flush = () => {
      if (pw) {
        this.add(host === 'default' ? 'NETRC_DEFAULT' : importName(host), user, host === 'default' ? '' : `https://${host}`,
          `${shortPath(f)} 의 machine ${host} 에서 옮김`, pw, f, pwLine, 'netrc');
      }
      host = '';
      user = '';
      pw = '';
      pwLine = 0;
    };
    toks.forEach(([w, ln]) => {
      if (expect) {
        if (expect === 'machine') {
          host = w;
        } else if (expect === 'login') {
          user = w;
        } else if (expect === 'password') {
          pw = w;
          pwLine = ln;
        }
        expect = '';
        return;
      }
      if (w === 'machine') {
        flush();
        expect = 'machine';
      } else if (w === 'default') {
        flush();
        host = 'default';
      } else if (w === 'login' || w === 'password' || w === 'account') {
        expect = w;
      }
    });
    flush();
  }

  parsePgpass(f) {
    readLines(f).forEach((line, idx) => {
      if (!line || line.startsWith('#')) {
        return;
      }
      const fl = [];
      let fld = '';
      let esc = false;
      for (const ch of Array.from(line)) {
        if (esc) {
          fld += ch;
          esc = false;
        } else if (ch === '\\') {
          esc = true;
        } else if (ch === ':' && fl.length < 4) {
          fl.push(fld);
          fld = '';
        } else {
          fld += ch;
        }
      }
      fl.push(fld);
      if (fl.length !== 5 || !fl[4]) {
        return;
      }
      this.add(importName(`PG_${fl[0]}_${fl[2]}`), fl[3], fl[0] === '*' ? '' : `postgresql://${fl[0]}:${fl[1]}/${fl[2]}`,
        `${shortPath(f)} 에서 옮김 (PostgreSQL ${fl[0]}:${fl[1]}/${fl[2]})`, fl[4], f, idx + 1, 'delete');
    });
  }

  parseAws(f) {
    let sec = '';
    let id = '';
    let secret = '';
    let sline = 0;
    const flush = () => {
      if (secret) {
        this.add(importName(`AWS_${sec.replace(/^profile /, '')}`), id, 'https://aws.amazon.com',
          `${shortPath(f)} 의 [${sec}] 에서 옮김. 사용자 이름은 액세스 키 ID`, secret, f, sline, 'delete');
      }
      id = '';
      secret = '';
      sline = 0;
    };
    readLines(f).forEach((line, idx) => {
      let m = line.match(/^\s*\[([^\]]+)\]\s*$/);
      if (m) {
        flush();
        sec = m[1];
        return;
      }
      m = line.match(/^\s*([A-Za-z_]+)\s*=\s*(.*\S)\s*$/);
      if (m) {
        const k = m[1].toLowerCase();
        if (k === 'aws_access_key_id') {
          id = m[2];
        } else if (k === 'aws_secret_access_key') {
          secret = m[2];
          sline = idx + 1;
        }
      }
    });
    flush();
  }

  parseGitCred(f) {
    readLines(f).forEach((line, idx) => {
      const m = line.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^:/@]*):([^@]*)@([^/]+)(\/.*)?$/);
      if (!m || !m[3]) {
        return;
      }
      const host = m[4];
      this.add(importName(`GIT_${host.split(':')[0]}`), urlDecode(m[2]), `${m[1]}://${host}`,
        `${shortPath(f)} 에서 옮김 (git 자격 증명 ${host})`, urlDecode(m[3]), f, idx + 1, 'delete');
    });
  }

  parse(f, say) {
    try {
      fs.accessSync(f, fs.constants.R_OK);
    } catch (e) {
      say(`읽을 수 없음: ${f}`);
      return;
    }
    const base = path.basename(f);
    if (base === '.netrc' || base === '_netrc') {
      this.parseNetrc(f);
    } else if (base === '.pgpass' || base === 'pgpass.conf') {
      this.parsePgpass(f);
    } else if (base === '.git-credentials') {
      this.parseGitCred(f);
    } else if (base === 'credentials' && path.basename(path.dirname(f)) === '.aws') {
      this.parseAws(f);
    } else {
      this.parseEnv(f);
    }
  }

  /** 같은 제안 이름이 여럿이면 뒤에 _2 · _3 … 을 붙임 */
  dedupe() {
    const seen = {};
    this.c.forEach((c) => {
      const base = c.name;
      let k = 2;
      while (seen[c.name]) {
        c.name = `${base}_${k++}`;
      }
      seen[c.name] = true;
    });
  }
}

/** 기본 대상: 현재 폴더의 .env · .env.*(예시 파일 제외)와 홈 폴더의 파일 중 있는 것 */
function defaultFiles() {
  const files = [];
  let names = [];
  try {
    names = fs.readdirSync('.').filter((n) => n === '.env' || n.startsWith('.env.')).sort();
  } catch (e) {
    names = [];
  }
  names.forEach((n) => {
    if (!/\.(example|sample|template|dist|defaults)$/.test(n) && fs.statSync(n).isFile()) {
      files.push(path.resolve(n));
    }
  });
  const h = C.home();
  ['.netrc', '.pgpass', path.join('.aws', 'credentials'), '.git-credentials'].forEach((n) => {
    const p = path.join(h, n);
    try {
      if (fs.statSync(p).isFile()) {
        files.push(p);
      }
    } catch (e) {
      // 없음
    }
  });
  return files;
}

/**
 * import 명령 본체
 * @param {string[]} args 인자
 * @param {object} store 저장소
 * @param {(s: string) => void} say 출력
 * @return {{code: number, moved: number}}
 */
async function runImport(args, store, say) {
  const files = [];
  let i = 0;
  while (args[i] === '--file') {
    if (!args[i + 1]) {
      say('--file 뒤에 파일 경로 필요');
      return { code: 2, moved: 0 };
    }
    files.push(path.resolve(args[i + 1]));
    i += 2;
  }
  const cmd = args[i];
  if (cmd !== 'scan' && cmd !== 'apply') {
    say('사용: keyring.js import [--file 파일]... scan | apply [--remove-source (--backup | --no-backup)] 번호[=이름] ...');
    return { code: 2, moved: 0 };
  }
  const rest = args.slice(i + 1);
  // 잠금을 쓰고 잠겨 있으면 원본 파일을 읽기 전에(값을 받기 전에) 종료 코드 6. 항목을 하나도 옮기지 않는다
  if (cmd === 'apply' && typeof store.prefetch === 'function') {
    const L = require('./lockstore');
    if (L.lockState(store) === 'locked') {
      throw new L.LockError();
    }
  }
  const imp = new Importer();
  (files.length ? files : defaultFiles()).forEach((f) => imp.parse(f, say));
  imp.dedupe();
  const c = imp.c;
  const exists = (n) => !!store.get(n, false);
  const user0 = os.userInfo().username;

  if (cmd === 'scan') {
    if (!c.length) {
      say('옮길 값 없음');
      return { code: 0, moved: 0 };
    }
    say('번호\t이름\t사용자 이름\t웹사이트\t출처\t길이\t상태');
    c.forEach((x, n) => {
      say([n + 1, x.name, x.user || user0, x.site, `${shortPath(x.file)}:${x.line}`, C.charLen(x.val), exists(x.name) ? '이미 있음' : '새 항목'].join('\t'));
    });
    return { code: 0, moved: 0 };
  }

  let remove = false;
  let backup = '';
  const sel = [];
  rest.forEach((a) => {
    if (a === '--remove-source') {
      remove = true;
    } else if (a === '--backup') {
      backup = 'yes';
    } else if (a === '--no-backup') {
      backup = 'no';
    } else {
      sel.push(a);
    }
  });
  if (remove && !backup) {
    say('--remove-source 는 --backup 또는 --no-backup 을 함께 줌');
    return { code: 2, moved: 0 };
  }
  if (!sel.length) {
    say('옮길 번호를 줌 (먼저 scan 으로 확인)');
    return { code: 2, moved: 0 };
  }
  let failed = 0;
  let moved = 0;
  const rmLines = {}; // "파일<SEP>줄" -> 동작
  for (const s of sel) {
    const n = s.split('=')[0];
    let nm = s.includes('=') ? s.slice(s.indexOf('=') + 1) : '';
    if (!/^[0-9]+$/.test(n) || Number(n) < 1 || Number(n) > c.length) {
      say(`건너뜀: ${s} (없는 번호)`);
      failed = 1;
      continue;
    }
    const x = c[Number(n) - 1];
    nm = nm || x.name;
    if (!C.NAME_RE.test(nm) || nm.startsWith('KS_')) {
      say(`건너뜀: ${n} (이름 규칙에 맞지 않음: ${nm})`);
      failed = 1;
      continue;
    }
    if (exists(nm)) {
      say(`건너뜀: ${n} (keyring/${nm} 이 이미 있음. 다른 이름으로: ${n}=새이름)`);
      failed = 1;
      continue;
    }
    const site = C.byteLen(x.site) > 256 ? '' : x.site;
    const item = { user: x.user || user0, pw: x.val, site, memo: x.memo };
    const bad = C.checkItem(nm, item);
    if (bad) {
      say(`건너뜀: ${n} (${bad})`);
      failed = 1;
      continue;
    }
    try {
      store.save(nm, item);
    } catch (e) {
      say(`실패: ${n} 저장을 확인하지 못함 (원본 유지)`);
      failed = 1;
      continue;
    }
    say(`옮김: ${shortPath(x.file)}:${x.line} -> keyring/${nm} (길이 ${C.charLen(x.val)})`);
    moved++;
    rmLines[x.file + SEP + x.line] = x.rm === 'comment' ? `comment:${nm}:${x.key}` : x.rm;
  }
  c.forEach((x) => {
    x.val = '';
  });

  if (remove && Object.keys(rmLines).length) {
    const done = [...new Set(Object.keys(rmLines).map((k) => k.split(SEP)[0]))];
    done.forEach((f) => {
      const raw = fs.readFileSync(f, 'utf8');
      const lines = raw.split('\n');
      const trailing = lines.length && lines[lines.length - 1] === '';
      if (trailing) {
        lines.pop();
      }
      const keep = [];
      lines.forEach((line, idx) => {
        const act = rmLines[f + SEP + (idx + 1)];
        if (!act) {
          keep.push(line);
          return;
        }
        const cr = line.endsWith('\r') ? '\r' : '';
        if (act.startsWith('comment:')) {
          const a = act.slice('comment:'.length);
          const nm = a.slice(0, a.indexOf(':'));
          keep.push(`# ${a.slice(a.indexOf(':') + 1)}: agent-keyring 으로 옮김 (keyring/${nm})${cr}`);
        } else if (act === 'netrc') {
          const w = line.replace(/\r$/, '').split(/\s+/).filter(Boolean);
          const o = [];
          for (let j = 0; j < w.length; j++) {
            if (w[j] === 'password' && j < w.length - 1) {
              j++;
              continue;
            }
            o.push(w[j]);
          }
          keep.push(o.join(' ') + cr);
        }
        // delete: 줄을 뺌
      });
      if (backup === 'yes') {
        let bak = `${f}.bak-agent-keyring`;
        if (fs.existsSync(bak)) {
          const d = new Date();
          const p2 = (v) => String(v).padStart(2, '0');
          bak = `${f}.bak-agent-keyring-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
        }
        fs.copyFileSync(f, bak);
        fs.chmodSync(bak, fs.statSync(f).mode & 0o777);
        say(`백업: ${shortPath(bak)} (원래 값이 들어 있음. 확인한 뒤 지움)`);
      }
      const mode = fs.statSync(f).mode & 0o777;
      fs.writeFileSync(f, keep.join('\n') + (keep.length ? '\n' : ''), { mode });
      say(`원본에서 지움: ${shortPath(f)}`);
    });
  } else if (!remove && moved > 0) {
    say('원본 파일의 값은 그대로 남아 있음. 지우려면 --remove-source 로 다시 실행');
  }
  return { code: failed, moved };
}

module.exports = { runImport, importName };
