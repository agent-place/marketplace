'use strict';
// 리눅스 저장소. 두 가지 중 하나를 쓰고, 처음 고른 것을 설정 파일(linux.store)에 적어 두어 바뀌지 않게 한다.
//   secret: Secret Service(GNOME 키링 · KWallet 등)를 secret-tool 로 쓴다. 데스크톱 로그인 세션에서 잠금이 풀린다.
//           항목 속성: app=agent-keyring, service=keyring/<NAME>, user, site, memo, mtime(UTC), gen(저장할 때마다 새 값).
//           값은 "b64:" + base64 로 저장한다(어떤 문자든 한 줄로 다뤄, secret-tool 출력의 다른 줄로 읽히지 않게).
//           저장은 새 gen 으로 먼저 쓰고 다시 읽어 확인한 뒤 예전 gen 을 지운다(저장 실패로 항목을 잃지 않음)
//   file:   화면 없는 서버 · Termux 처럼 Secret Service 가 없을 때. 전체 항목을 AES-256-GCM 으로 암호화한 파일
//           (${XDG_DATA_HOME:-~/.local/share}/agent-keyring/store.enc) 하나에 두고, 키는 설정 폴더의 store.key(권한 600)에 둔다.
//           SSH 개인 키와 같은 보호 수준이다(이 사용자로 실행되는 프로그램은 읽을 수 있음)
// 시험용 환경 변수 KS_STORE=secret|file 로 고를 수 있다.
// 동기화 시험용: KS_TEST_LIST_FAIL(1 이면 목록 읽기가 실패한 것으로), KS_TEST_UNREADABLE(쉼표로 나눈 이름. 목록에는 있지만 값을 읽지 못한 것으로). readLocal 만 본다
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PREFIX, NAME_RE, confDir, dataDir, ensureDir, readConfig, writeConfig, writeFileAtomic, run, which, nowIso, lock, unlock } = require('./common');

const APP = 'agent-keyring';

class SecretStore {
  constructor() {
    this.kind = 'secret';
    this.tool = which('secret-tool');
  }

  /** Secret Service 에 닿는지 */
  static available() {
    if (!which('secret-tool')) {
      return false;
    }
    const r = run('secret-tool', ['search', '--all', 'app', `${APP}-probe`]);
    return r.code === 0 || (r.code === 1 && !r.err.trim());
  }

  check() {
    if (!this.tool) {
      throw new Error('secret-tool 이 없음 (libsecret-tools 패키지). 설치하거나 파일 저장소를 씀');
    }
  }

  /** secret-tool search 출력의 항목 블록들. 값(secret) 줄은 읽지 않는다 */
  search(attrs) {
    this.check();
    // secret-tool 은 항목 정보를 표준 출력 · 표준 오류에 나눠 쓰는 판이 있어 순서를 지키려고 한 흐름으로 합쳐 읽음
    const r = run('sh', ['-c', 'exec secret-tool "$@" 2>&1', 'sh', 'search', '--all'].concat(attrs));
    // 찾은 것이 없으면 종료 코드 1 에 출력 없음. 그 밖의 실패를 빈 목록으로 보면 동기화가 모든 항목을 지운 것으로 판정한다
    if (r.code !== 0 && !/^\[/m.test(r.out) && (r.code !== 1 || r.out.trim())) {
      throw new Error(`Secret Service 에 접근할 수 없음: ${r.out.trim().split('\n')[0] || `secret-tool 종료 코드 ${r.code}`}`);
    }
    const blocks = [];
    let cur = null;
    r.out.split('\n').forEach((line) => {
      if (/^\[.*\]$/.test(line.trim())) {
        cur = { attrs: {} };
        blocks.push(cur);
        return;
      }
      const m = line.match(/^attribute\.([A-Za-z0-9_]+) = (.*)$/);
      if (m && cur) {
        cur.attrs[m[1]] = m[2];
      }
    });
    return blocks.map((b) => b.attrs).filter((a) => a.app === APP && String(a.service || '').startsWith(PREFIX));
  }

  rows() {
    const byName = {};
    this.search(['app', APP]).forEach((a) => {
      const name = a.service.slice(PREFIX.length);
      // 같은 이름이 둘이면(저장 중 멈춤) 최근 것
      if (!byName[name] || (a.mtime || '') > (byName[name].mtime || '')) {
        byName[name] = { name, user: a.user || '', site: a.site || '', memo: a.memo || '', mtime: a.mtime || '', gen: a.gen || '' };
      }
    });
    return byName;
  }

  list() {
    const rows = this.rows();
    return Object.keys(rows).sort().map((n) => rows[n]);
  }

  readSecret(attrs) {
    const r = run('secret-tool', ['lookup'].concat(attrs));
    if (r.code !== 0) {
      return null;
    }
    return r.out.startsWith('b64:') ? Buffer.from(r.out.slice(4).trim(), 'base64').toString('utf8') : r.out;
  }

  get(name, withPw) {
    const row = this.rows()[name];
    if (!row) {
      return null;
    }
    const item = Object.assign({}, row);
    if (withPw) {
      item.pw = this.readSecret(['app', APP, 'service', PREFIX + name, 'gen', row.gen]);
      if (item.pw === null) {
        item.pw = this.readSecret(['app', APP, 'service', PREFIX + name]);
      }
      if (item.pw === null) {
        return null;
      }
    }
    return item;
  }

  /** 저장하고 다시 읽어 확인. 확인되면 예전 항목을 지움 */
  save(name, item) {
    this.check();
    const gen = crypto.randomBytes(8).toString('hex');
    const mtime = item.mtime || nowIso();
    const attrs = ['app', APP, 'service', PREFIX + name, 'user', item.user || '', 'site', item.site || '', 'memo', item.memo || '', 'mtime', mtime, 'gen', gen];
    const secret = 'b64:' + Buffer.from(item.pw, 'utf8').toString('base64');
    const r = run('secret-tool', ['store', `--label=${PREFIX}${name}`].concat(attrs), secret);
    if (r.code !== 0) {
      throw new Error(`저장 실패: ${(r.err || '').trim().split('\n')[0]}`);
    }
    if (this.readSecret(['app', APP, 'service', PREFIX + name, 'gen', gen]) !== item.pw) {
      throw new Error('저장 확인 실패 (다시 읽은 값이 다름)');
    }
    this.search(['app', APP, 'service', PREFIX + name]).filter((a) => a.gen && a.gen !== gen).forEach((a) => {
      run('secret-tool', ['clear', 'app', APP, 'service', PREFIX + name, 'gen', a.gen]);
    });
  }

  remove(name) {
    this.check();
    const had = !!this.rows()[name];
    run('secret-tool', ['clear', 'app', APP, 'service', PREFIX + name]);
    return had && !this.rows()[name];
  }

  /** 동기화용: 모든 항목과 값 */
  all() {
    const out = {};
    this.list().forEach((row) => {
      const it = this.get(row.name, true);
      if (it) {
        out[row.name] = it;
      }
    });
    return out;
  }
}

class FileStore {
  constructor() {
    this.kind = 'file';
    this.file = process.env.KS_STORE_FILE || path.join(dataDir(), 'store.enc');
    this.keyFile = process.env.KS_STORE_KEY || path.join(confDir(), 'store.key');
    this.lockDir = `${this.file}.lock`;
  }

  key(create) {
    try {
      const k = Buffer.from(fs.readFileSync(this.keyFile, 'utf8').trim(), 'hex');
      if (k.length === 32) {
        return k;
      }
      throw new Error(`키 파일이 올바르지 않음: ${this.keyFile}`);
    } catch (e) {
      if (e.code !== 'ENOENT' || !create) {
        if (e.code === 'ENOENT') {
          return null;
        }
        throw e;
      }
    }
    if (fs.existsSync(this.file)) {
      throw new Error(`저장소 파일은 있는데 키 파일이 없음: ${this.keyFile}. 키 파일을 되살리기 전에는 저장하지 않음`);
    }
    ensureDir(path.dirname(this.keyFile));
    const k = crypto.randomBytes(32);
    fs.writeFileSync(this.keyFile, k.toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
    return k;
  }

  load() {
    if (!fs.existsSync(this.file)) {
      return { version: 1, items: {} };
    }
    const k = this.key(false);
    if (!k) {
      throw new Error(`키 파일이 없어 저장소를 열 수 없음: ${this.keyFile}`);
    }
    const buf = fs.readFileSync(this.file);
    if (buf.slice(0, 4).toString() !== 'AKS1' || buf.length < 32) {
      throw new Error(`저장소 파일 형식이 아님: ${this.file}`);
    }
    const d = crypto.createDecipheriv('aes-256-gcm', k, buf.slice(4, 16));
    d.setAuthTag(buf.slice(16, 32));
    const plain = Buffer.concat([d.update(buf.slice(32)), d.final()]).toString('utf8');
    const data = JSON.parse(plain);
    data.items = data.items || {};
    return data;
  }

  write(data) {
    const k = this.key(true);
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv);
    const ct = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
    ensureDir(path.dirname(this.file));
    writeFileAtomic(this.file, Buffer.concat([Buffer.from('AKS1'), iv, c.getAuthTag(), ct]), 0o600);
  }

  /** 읽고 고쳐 쓰는 동안 다른 프로세스(자동 동기화 등)가 끼어들지 않게 잠금 */
  update(fn) {
    ensureDir(path.dirname(this.file));
    if (!lock(this.lockDir, 15)) {
      throw new Error(`저장소가 잠겨 있음 (${this.lockDir}). 다른 작업이 끝난 뒤 다시 실행`);
    }
    try {
      const data = this.load();
      const r = fn(data);
      this.write(data);
      return r;
    } finally {
      unlock(this.lockDir);
    }
  }

  list() {
    const items = this.load().items;
    return Object.keys(items).sort().map((n) => ({ name: n, user: items[n].user || '', site: items[n].site || '', memo: items[n].memo || '', mtime: items[n].mtime || '' }));
  }

  get(name, withPw) {
    const it = this.load().items[name];
    if (!it) {
      return null;
    }
    const out = { name, user: it.user || '', site: it.site || '', memo: it.memo || '', mtime: it.mtime || '' };
    if (withPw) {
      out.pw = it.pw;
    }
    return out;
  }

  save(name, item) {
    this.update((data) => {
      data.items[name] = { user: item.user || '', pw: item.pw, site: item.site || '', memo: item.memo || '', mtime: item.mtime || nowIso() };
    });
    const back = this.get(name, true);
    if (!back || back.pw !== item.pw) {
      throw new Error('저장 확인 실패 (다시 읽은 값이 다름)');
    }
  }

  remove(name) {
    return this.update((data) => {
      const had = !!data.items[name];
      delete data.items[name];
      return had;
    });
  }

  all() {
    const items = this.load().items;
    const out = {};
    Object.keys(items).forEach((n) => {
      out[n] = Object.assign({ name: n }, items[n]);
    });
    return out;
  }
}

/**
 * 동기화용 사용자 항목. items = {이름: {user, pw, site, memo, mtime}}(KS_ 와 이름 규칙에 맞지 않는 것은 뺌),
 * unreadable = 목록에는 있지만 값을 읽지 못한 이름(잠긴 Secret Service 컬렉션 등). 동기화는 이 이름을 지운 것으로 보지 않고 건드리지 않는다.
 * 목록 자체를 읽지 못하면 예외(빈 목록으로 보면 모든 항목이 지워진 것으로 판정되므로)
 * @return {{items: Object, unreadable: string[]}}
 */
function readLocal(store) {
  if (process.env.KS_TEST_LIST_FAIL) {
    throw new Error('목록을 읽지 못함 (KS_TEST_LIST_FAIL)');
  }
  const fake = String(process.env.KS_TEST_UNREADABLE || '').split(',');
  const items = {};
  const unreadable = [];
  // 잠금 저장소는 ks1: 값을 한 번의 요청으로 모두 푼다(항목마다 상주 프로그램에 묻지 않음). 잠김 · 변조는 그대로 예외
  if (typeof store.prefetch === 'function') {
    store.prefetch();
  }
  store.list().filter((r) => NAME_RE.test(r.name) && !r.name.startsWith('KS_')).forEach((r) => {
    const it = fake.indexOf(r.name) >= 0 ? null : store.get(r.name, true);
    if (it && typeof it.pw === 'string') {
      items[r.name] = it;
    } else {
      unreadable.push(r.name);
    }
  });
  return { items, unreadable };
}

/** 읽지 못한 항목 줄 */
const unreadableLine = (names) => `실패: 바탕 저장소에서 값을 읽지 못해 동기화하지 않은 항목: ${names.join(', ')} (저장소 잠금을 푼 뒤 다시 동기화하십시오)`;

/**
 * 쓸 저장소(작업 저장소). 설정 파일에 적힌 것, 없으면 Secret Service 가 되면 secret, 아니면 file 로 정해 적어 둔다.
 * Bitwarden 은 이 저장소와 양방향으로 동기화한다(lib/bitwarden.js sync)
 */
function openStore() {
  let kind = process.env.KS_STORE || '';
  if (!kind) {
    const c = readConfig();
    kind = (c.linux && c.linux.store) || '';
    if (!kind) {
      kind = SecretStore.available() ? 'secret' : 'file';
      c.linux = Object.assign({}, c.linux, { store: kind });
      try {
        writeConfig(c);
      } catch (e) {
        // 설정 폴더에 쓸 수 없으면 다음에 다시 고름
      }
    }
  }
  let inner = null;
  if (kind === 'secret') {
    inner = new SecretStore();
  } else if (kind === 'file') {
    inner = new FileStore();
  } else {
    throw new Error(`알 수 없는 저장소: ${kind} (secret | file)`);
  }
  // PIN 잠금을 쓰면(keyring/KS_LOCK 있음) 값 읽기 · 쓰기를 상주 프로그램으로 암호화 · 복호화하는 저장소로 감싼다.
  // lockstore.js 는 잠금을 쓸 때만 불러온다(잠금이 없으면 지금과 같은 동작)
  if (inner.get('KS_LOCK', false)) {
    const { LockedStore } = require('./lockstore');
    return new LockedStore(inner);
  }
  return inner;
}

/** 저장소 설명(셋업 · 목록 안내용). 잠금을 쓰면 끝에 ", 잠금 사용" */
function describeStore(s) {
  if (s && s.inner && s instanceof require('./lockstore').LockedStore) {
    return `${describeStore(s.inner)}, 잠금 사용`;
  }
  return s.kind === 'secret' ? 'Secret Service (secret-tool)' : `암호화 파일 (${s.file})`;
}

module.exports = { openStore, describeStore, readLocal, unreadableLine, SecretStore, FileStore };
