'use strict';
// 리눅스 동기화 엔진. macOS sync.js · Windows sync.ps1 과 같은 형식 · 규칙으로 저장소 항목과 동기화 위치의 암호화 파일을 3방향 병합한다.
// 동기화 위치: secrets.json.age(전체 항목, 승인된 PC 공개 키로만 암호화) · recipients.txt(PC 별 공개 키와 기기 이름 · OS · 추가 일시)
// base 파일: 마지막으로 동기화한 내용(이 PC 공개 키로만 암호화). 병합 기준
// 값 · 비밀 키는 age 의 표준 입력으로만 넘기고 출력 · 인자 · 파일(암호화 파일 제외)에 남기지 않는다
// 묶음 형식(version 2), 승인 목록(approved · revoked), 안전 병합, 충돌 사본 합치기, 삭제 표시 90일은 macOS sync.js 주석 참고
// 동기화는 양자 내성 키만 쓴다. X25519 로만 암호화된 예전 형식 원격 파일 · base · 충돌 사본은 버리고 다시 만든다
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { run, isTermux, nowIso, checkItem } = require('./common');

const TOMBSTONE_DAYS = 90;
const FORMAT_VERSION = 2;
const HISTORY_MAX = 100;
const REMOTE_NAME = 'secrets.json.age';
const COPY_PATTERN = /^secrets\.json.+\.age$/;
// 양자 내성 키(age1pq1…)로 암호화한 파일 헤더의 수신자 종류. age 1.3 기준
const PQ_STANZA = 'mlkem768x25519';

class SyncFail extends Error {}

function fail(message) {
  throw new SyncFail(message);
}

function inScope(name, filter) {
  return /^[A-Z0-9_]+$/.test(name) && !name.startsWith('KS_') && (!filter || filter.test(name));
}

function same(a, b) {
  return !!a && !!b && a.user === b.user && a.pw === b.pw && a.site === b.site && a.memo === b.memo;
}

function uniqueIds(ids) {
  return ids.filter((v, i) => v && ids.indexOf(v) === i).slice(0, HISTORY_MAX);
}

function decrypt(file, identity, soft) {
  if (!fs.existsSync(file)) {
    return { items: {}, deleted: {}, history: [] };
  }
  // 비밀 키는 표준 입력(-i -)으로 넘김
  const r = run('age', ['-d', '-i', '-', file], identity + '\n');
  if (r.code !== 0) {
    if (soft) {
      return null;
    }
    fail(`${file} 복호화 실패: ${r.err.trim()}`);
  }
  const data = JSON.parse(r.out);
  data.items = data.items || {};
  data.deleted = data.deleted || {};
  data.history = data.history || [];
  return data;
}

function encrypt(file, recipients, plain) {
  const args = ['-e', '-o', file];
  recipients.forEach((r) => args.push('-r', r));
  const r = run('age', args, plain);
  if (r.code !== 0) {
    fail(`${file} 암호화 실패: ${r.err.trim()}`);
  }
}

function absorb(target, other) {
  Object.keys(other.items).forEach((n) => {
    const a = target.items[n];
    const b = other.items[n];
    if (!a || (!same(a, b) && (b.mtime || '') > (a.mtime || ''))) {
      target.items[n] = b;
    }
  });
  Object.keys(other.deleted).forEach((n) => {
    if (!target.deleted[n] || other.deleted[n] > target.deleted[n]) {
      target.deleted[n] = other.deleted[n];
    }
  });
  Object.keys(target.deleted).forEach((n) => {
    if (target.items[n]) {
      if ((target.items[n].mtime || '') >= target.deleted[n]) {
        delete target.deleted[n];
      } else {
        delete target.items[n];
      }
    }
  });
  target.history = uniqueIds([other.id].concat(other.history || [], target.history || []));
  target.rev = Math.max(target.rev || 0, other.rev || 0);
}

// ── 새 PC 승인 (macOS sync.js · Windows trust.ps1 과 같은 규칙) ──
function cleanInfo(v) {
  return String(v || '').replace(/[|#\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function parseInfo(s) {
  const r = { name: '', os: '', added: '' };
  if (!/^name:/.test(s)) {
    r.name = cleanInfo(s);
    return r;
  }
  s.split('|').forEach((part) => {
    const m = part.trim().match(/^(name|os|added):\s*(.*)$/);
    if (m) {
      r[m[1]] = cleanInfo(m[2]);
    }
  });
  return r;
}

function parseRecipients(text) {
  const out = [];
  let info = null;
  String(text || '').split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (line.startsWith('#')) {
      info = parseInfo(line.slice(1).trim());
    } else if (/^age1[0-9a-z]+$/.test(line)) {
      if (!out.some((e) => e.key === line)) {
        out.push(Object.assign({ key: line }, info || { name: '', os: '', added: '' }));
      }
      info = null;
    } else {
      info = null;
    }
  });
  return out;
}

function formatEntry(e) {
  return `# name: ${cleanInfo(e.name)} | os: ${cleanInfo(e.os)} | added: ${cleanInfo(e.added)}\n${e.key}\n`;
}

function appendEntry(text, e) {
  const t = String(text || '').replace(/\s*$/, '');
  return (t ? t + '\n' : '') + formatEntry(e);
}

function removeEntries(text, keys) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((raw) => {
    if (keys.indexOf(raw.trim()) >= 0) {
      if (out.length && out[out.length - 1].trim().startsWith('#')) {
        out.pop();
      }
      return;
    }
    out.push(raw);
  });
  const t = out.join('\n').replace(/\s*$/, '');
  return t ? t + '\n' : '';
}

function describe(e) {
  return `${e.name || '(이름 없음)'} · ${e.os || 'OS 모름'} · 추가 ${e.added || '모름'} · 키 ${e.key}`;
}

function pickDevice(cands, sel) {
  const s = String(sel || '').trim();
  if (!s) {
    return { error: '빈 값' };
  }
  let hits = cands.filter((c) => c.key === s);
  if (!hits.length && s.startsWith('age1') && s.length >= 10) {
    hits = cands.filter((c) => c.key.startsWith(s));
  }
  if (!hits.length) {
    hits = cands.filter((c) => c.name && c.name.toLowerCase() === s.toLowerCase());
  }
  if (!hits.length) {
    return { error: '맞는 PC 없음' };
  }
  if (hits.length > 1) {
    return { error: `여러 PC 가 맞음 (${hits.map((h) => h.key.slice(0, 16)).join(', ')}). 공개 키 앞부분을 더 길게` };
  }
  return { entry: hits[0] };
}

function resolveTrust(o) {
  const approved = {};
  const revoked = {};
  const errors = [];
  const log = [];
  const infoOf = (k) => o.entries.find((e) => e.key === k) || (k === o.self.key ? o.self : { key: k, name: '', os: '', added: '' });
  const record = (k, by) => {
    const e = infoOf(k);
    return { name: e.name || '', os: e.os || '', added: e.added || '', approvedAt: o.now, approvedBy: by };
  };
  const remote = o.remote || {};
  if (remote.approved && typeof remote.approved === 'object') {
    Object.keys(remote.approved).forEach((k) => {
      approved[k] = remote.approved[k];
    });
    Object.keys(remote.revoked || {}).forEach((k) => {
      revoked[k] = remote.revoked[k];
    });
  } else if (o.remoteExists) {
    const keys = (remote.recipients || []).filter((k) => /^age1/.test(k));
    keys.forEach((k) => {
      approved[k] = record(k, '이전 버전 파일');
    });
    if (keys.length) {
      log.push(`승인 목록이 없는 이전 형식 파일: 지금 받는 PC ${keys.length}대를 승인된 것으로 봄`);
    }
  }
  if (!approved[o.self.key]) {
    approved[o.self.key] = record(o.self.key, o.writer);
    delete revoked[o.self.key];
    if (o.remoteExists && remote.approved) {
      log.push('이 PC 를 승인 목록에 넣음 (원격 파일을 읽을 수 있음)');
    }
  }
  const pendingOf = () => o.entries.filter((e) => !approved[e.key]);
  (o.approve || []).forEach((sel) => {
    const m = pickDevice(pendingOf(), sel);
    if (m.error) {
      errors.push(`승인 ${sel}: ${m.error}`);
      return;
    }
    approved[m.entry.key] = record(m.entry.key, o.writer);
    delete revoked[m.entry.key];
    log.push(`승인함: ${describe(m.entry)}`);
  });
  const removedKeys = [];
  (o.remove || []).forEach((sel) => {
    const cands = Object.keys(approved).sort().map((k) => ({
      key: k, name: approved[k].name || '', os: approved[k].os || '', added: approved[k].added || '',
    })).concat(pendingOf().filter((e) => removedKeys.indexOf(e.key) < 0));
    const m = pickDevice(cands, sel);
    if (m.error) {
      errors.push(`승인 취소 ${sel}: ${m.error}`);
      return;
    }
    if (m.entry.key === o.self.key) {
      errors.push(`승인 취소 ${sel}: 이 PC 는 뺄 수 없음. 다른 PC 에서 뺀다`);
      return;
    }
    delete approved[m.entry.key];
    revoked[m.entry.key] = o.now;
    removedKeys.push(m.entry.key);
    const i = infoOf(m.entry.key);
    log.push(`승인 취소: ${describe({
      key: m.entry.key, name: m.entry.name || i.name, os: m.entry.os || i.os, added: m.entry.added || i.added,
    })}`);
  });
  const pending = pendingOf().filter((e) => removedKeys.indexOf(e.key) < 0)
    .map((e) => Object.assign({}, e, { revoked: !!revoked[e.key] }));
  return { approved, revoked, pending, removedKeys, errors, log };
}

function absorbTrust(target, other) {
  if (!other.approved && !target.approved) {
    return;
  }
  if (!target.approved) {
    target.approved = {};
    (target.recipients || []).forEach((k) => {
      target.approved[k] = { name: '', os: '', added: '', approvedAt: '', approvedBy: '이전 버전 파일' };
    });
  }
  target.revoked = target.revoked || {};
  const oa = other.approved || {};
  if (!other.approved) {
    (other.recipients || []).forEach((k) => {
      oa[k] = { name: '', os: '', added: '', approvedAt: '', approvedBy: '이전 버전 파일' };
    });
  }
  Object.keys(oa).forEach((k) => {
    const a = target.approved[k];
    if (!a || (oa[k].approvedAt || '') > (a.approvedAt || '')) {
      target.approved[k] = oa[k];
    }
  });
  Object.keys(other.revoked || {}).forEach((k) => {
    if (!target.revoked[k] || other.revoked[k] > target.revoked[k]) {
      target.revoked[k] = other.revoked[k];
    }
  });
  Object.keys(target.revoked).forEach((k) => {
    if (target.approved[k]) {
      if ((target.approved[k].approvedAt || '') > target.revoked[k]) {
        delete target.revoked[k];
      } else {
        delete target.approved[k];
      }
    }
  });
}

/**
 * 양자 내성 키로는 읽을 수 없는 예전 형식(X25519 로만 암호화) age 파일인지. 헤더의 수신자 줄(`-> <종류> …`)만 읽는다.
 * age 는 양자 내성 수신자와 X25519 수신자를 한 파일에 섞지 않으므로 종류 하나로 가른다
 * @param {string} file age 파일
 * @return {boolean} 파일이 있고 수신자 줄 중 양자 내성 종류(PQ_STANZA)가 하나도 없으면 true
 */
function oldFormat(file) {
  if (!fs.existsSync(file)) {
    return false;
  }
  const lines = fs.readFileSync(file).toString('latin1').split('\n');
  const end = lines.findIndex((l) => l.startsWith('---'));
  const types = lines.slice(0, end < 0 ? lines.length : end)
    .filter((l) => l.startsWith('-> '))
    .map((l) => l.split(' ')[1]);
  return types.length > 0 && types.indexOf(PQ_STANZA) < 0;
}

/** 이 PC 의 기기 이름 · OS */
function deviceInfo() {
  const name = cleanInfo(process.env.KS_DEVICE_NAME || os.hostname().split('.')[0]);
  let osName = 'Linux';
  if (isTermux()) {
    const v = run('getprop', ['ro.build.version.release']).out.trim();
    osName = v ? `Android ${v} (Termux)` : 'Android (Termux)';
  } else {
    try {
      const m = fs.readFileSync('/etc/os-release', 'utf8').match(/^PRETTY_NAME="?([^"\n]*)"?/m);
      if (m && m[1]) {
        osName = /linux/i.test(m[1]) ? m[1] : `Linux (${m[1]})`;
      }
    } catch (e) {
      // 그대로 Linux
    }
  }
  return { name, os: cleanInfo(osName) };
}

/**
 * 동기화한다
 * @param {object} o dir(동기화 폴더) · baseFile · approve · remove(고르는 값 목록) · store · identity(age 비밀 키) · filter(정규식, 시험용)
 * @return {string} 처리 요약
 */
function syncFolder(o) {
  const { dir, baseFile, store, identity } = o;
  const approveSel = o.approve || [];
  const removeSel = o.remove || [];
  const filter = o.filter || null;
  const pub = run('age-keygen', ['-y'], identity + '\n').out.trim();
  if (!pub.startsWith('age1')) {
    fail('age 공개 키를 만들지 못함');
  }
  if (!pub.startsWith('age1pq1')) {
    fail('이 PC 의 age 키가 예전 형식(X25519)임. 동기화는 양자 내성 키만 씀');
  }
  const remoteFile = path.join(dir, REMOTE_NAME);
  if (fs.existsSync(baseFile) && !fs.existsSync(remoteFile)) {
    fail(`원격 파일(${REMOTE_NAME})이 없음. 클라우드 앱이 아직 받지 않았거나 지워진 것일 수 있음. `
      + '동기화 폴더 · 저장소를 확인한 뒤 다시 실행. 이 PC 항목으로 처음부터 다시 올리려면 설정 폴더의 sync-base.age 를 지운 뒤 동기화');
  }
  // 예전 형식 파일 버리기. 원격을 버리면 base 도 함께 버린다(까닭은 macOS sync.js 같은 자리 주석)
  const discarded = [];
  if (oldFormat(remoteFile)) {
    fs.rmSync(remoteFile, { force: true });
    fs.rmSync(baseFile, { force: true });
    discarded.push(`예전 형식(X25519) 원격 파일 버림: ${REMOTE_NAME}. 이 PC 항목으로 양자 내성 키 암호화 파일을 다시 만듦`);
  } else if (oldFormat(baseFile)) {
    fs.rmSync(baseFile, { force: true });
    discarded.push('예전 형식(X25519) base 버림: 원격과 처음 동기화하듯 병합');
  }
  fs.readdirSync(dir)
    .filter((f) => f !== REMOTE_NAME && COPY_PATTERN.test(f) && oldFormat(path.join(dir, f)))
    .sort()
    .forEach((f) => {
      fs.rmSync(path.join(dir, f), { force: true });
      discarded.push(`예전 형식(X25519) 충돌 사본 버림: ${f}`);
    });
  const now = nowIso();
  const device = deviceInfo();
  const self = { key: pub, name: device.name, os: device.os, added: now };
  const recipientsFile = path.join(dir, 'recipients.txt');
  let recipientsText = fs.existsSync(recipientsFile) ? fs.readFileSync(recipientsFile, 'utf8') : '';
  let entries = parseRecipients(recipientsText);
  let addedRecipient = false;
  if (!entries.some((e) => e.key === pub)) {
    recipientsText = appendEntry(recipientsText, self);
    fs.writeFileSync(recipientsFile, recipientsText);
    entries = parseRecipients(recipientsText);
    addedRecipient = true;
  }
  const selfEntry = entries.find((e) => e.key === pub);

  const base = decrypt(baseFile, identity);
  const remote = decrypt(remoteFile, identity, true);
  if (!remote) {
    return discarded.concat([
      addedRecipient ? `이 PC 공개 키를 recipients.txt 에 추가 (${pub})` : '이 PC 공개 키는 이미 recipients.txt 에 있음',
      `승인 대기(이 PC): ${describe(selfEntry)}`,
      '원격 항목을 아직 읽을 수 없음. 이미 쓰고 있는 PC 에서 이 PC 를 승인해야 한다("키링 동기화 승인" → sync --approve).',
      '그 PC 가 승인하고 동기화하면 이 PC 도 읽도록 다시 암호화되니, 그 뒤 이 PC 에서 다시 동기화',
    ]).concat(approveSel.length || removeSel.length ? ['승인 · 승인 취소는 승인된 PC 에서만 할 수 있어 하지 않음'] : []).join('\n');
  }
  const log = discarded.slice();
  const copies = [];
  fs.readdirSync(dir).filter((f) => f !== REMOTE_NAME && COPY_PATTERN.test(f)).sort().forEach((f) => {
    const copy = decrypt(path.join(dir, f), identity, true);
    if (!copy) {
      log.push(`충돌 사본 읽기 실패 ${f} (남겨 둠)`);
      return;
    }
    absorb(remote, copy);
    absorbTrust(remote, copy);
    copies.push(f);
  });

  const trust = resolveTrust({
    remote, remoteExists: fs.existsSync(remoteFile), entries, self: selfEntry, approve: approveSel, remove: removeSel,
    now, writer: device.name,
  });
  if (trust.errors.length) {
    const lines = trust.errors.slice();
    trust.pending.forEach((e) => lines.push(`승인 대기: ${describe(e)}`));
    Object.keys(trust.approved).forEach((k) => lines.push(`승인됨: ${describe(Object.assign({ key: k }, trust.approved[k]))}`));
    fail(lines.join('\n'));
  }
  trust.log.forEach((l) => log.push(l));
  const oldKeys = Array.from(new Set(Object.keys(trust.approved).concat(trust.pending.map((e) => e.key))))
    .filter((k) => !k.startsWith('age1pq1')).sort();
  oldKeys.forEach((k) => {
    const info = trust.approved[k] || trust.pending.find((e) => e.key === k) || {};
    delete trust.approved[k];
    log.push(`예전 형식(X25519) 키라 뺌: ${describe({
      key: k, name: info.name || '', os: info.os || '', added: info.added || '',
    })}. 그 PC 에서 셋업을 다시 저장하면 양자 내성 키로 다시 올라옴`);
  });
  trust.pending = trust.pending.filter((e) => e.key.startsWith('age1pq1'));
  const dropKeys = trust.removedKeys.concat(oldKeys);
  if (dropKeys.length) {
    fs.writeFileSync(recipientsFile, removeEntries(recipientsText, dropKeys));
  }

  const linked = !base.id || remote.id === base.id || remote.history.includes(base.id);
  const safe = copies.length > 0 || (fs.existsSync(remoteFile) && !linked);
  if (safe) {
    log.push('안전 병합: 원격 파일이 이 PC 가 마지막으로 본 것과 이어지지 않음(클라우드 미반영 · 동시 쓰기 · 충돌 사본). '
      + '양쪽 항목을 모두 남기고, 같은 이름은 최근 수정 값, 삭제는 그 뒤에 수정되지 않은 항목에만 반영');
  }

  const localAll = store.all();
  const local = {};
  Object.keys(localAll).forEach((n) => {
    if (inScope(n, filter)) {
      const it = localAll[n];
      local[n] = { user: it.user || '', pw: it.pw, site: it.site || '', memo: it.memo || '', mtime: it.mtime || '' };
    }
  });
  const writeLocal = (n, item) => {
    if (checkItem(n, item)) {
      return false;
    }
    try {
      store.save(n, { user: item.user, pw: item.pw, site: item.site || '', memo: item.memo || '', mtime: item.mtime || now });
      return true;
    } catch (e) {
      return false;
    }
  };
  const result = {};
  const deleted = {};
  Object.keys(remote.deleted).forEach((n) => {
    deleted[n] = remote.deleted[n];
  });
  let dirty = safe;
  const names = new Set([].concat(Object.keys(base.items), Object.keys(local), Object.keys(remote.items), Object.keys(remote.deleted)));
  Array.from(names).sort().forEach((n) => {
    if (!inScope(n, filter)) {
      if (remote.items[n]) {
        result[n] = remote.items[n];
      }
      return;
    }
    const B = base.items[n];
    const L = local[n] && B && same(local[n], B) ? Object.assign({}, local[n], { mtime: B.mtime || local[n].mtime }) : local[n];
    const R = remote.items[n];
    let take;
    if (safe) {
      const tomb = remote.deleted[n];
      if (L && R) {
        take = same(L, R) || (L.mtime || '') >= (R.mtime || '') ? 'local' : 'remote';
      } else if (L) {
        take = tomb && tomb > (L.mtime || '') ? 'delete' : 'local';
      } else {
        take = R ? 'remote' : 'none';
      }
      if (L && R && !same(L, R)) {
        log.push(`충돌 ${n}: ${take === 'local' ? '이 PC' : '원격'} 값 사용 (최근 수정 우선)`);
      }
    } else {
      const localChanged = !(same(L, B) || (!L && !B));
      const remoteChanged = !(same(R, B) || (!R && !B));
      take = 'local';
      if (localChanged && remoteChanged && !same(L, R) && (L || R)) {
        if (!L) {
          take = 'remote';
        } else if (!R) {
          take = 'local';
        } else {
          take = (L.mtime || '') >= (R.mtime || '') ? 'local' : 'remote';
        }
        log.push(`충돌 ${n}: ${take === 'local' ? '이 PC' : '원격'} 값 사용 (최근 수정 · 삭제보다 남은 값 우선)`);
      } else if (!localChanged && remoteChanged) {
        take = 'remote';
      }
      if (take === 'local' && !L) {
        take = B || R ? 'delete-up' : 'none';
      } else if (take === 'remote' && !R) {
        take = L ? 'delete' : 'none';
      }
    }

    if (take === 'local') {
      result[n] = L;
      delete deleted[n];
      if (!same(L, R)) {
        log.push(`올림 ${n}`);
        dirty = true;
      }
    } else if (take === 'delete-up') {
      deleted[n] = now;
      if (R) {
        log.push(`삭제 올림 ${n}`);
        dirty = true;
      }
    } else if (take === 'remote') {
      if (writeLocal(n, R)) {
        result[n] = R;
        delete deleted[n];
        log.push(`받음 ${n}`);
      } else {
        result[n] = L || R;
        log.push(`받기 실패 ${n} (사용자 이름 · 웹사이트 · 메모에 줄바꿈이 있거나 저장 확인 실패)`);
      }
    } else if (take === 'delete') {
      try {
        store.remove(n);
      } catch (e) {
        log.push(`삭제 받기 실패 ${n}: ${e.message}`);
      }
      log.push(`삭제 받음 ${n}`);
      deleted[n] = remote.deleted[n] || now;
    } else if (remote.deleted[n]) {
      deleted[n] = remote.deleted[n];
    }
  });

  const limit = new Date(Date.now() - TOMBSTONE_DAYS * 86400000).toISOString();
  Object.keys(deleted).forEach((n) => {
    if (deleted[n] < limit || result[n]) {
      delete deleted[n];
    }
  });

  const sortedRecipients = Object.keys(trust.approved).sort();
  const approved = {};
  sortedRecipients.forEach((k) => {
    approved[k] = trust.approved[k];
  });
  const revoked = {};
  Object.keys(trust.revoked).sort().forEach((k) => {
    revoked[k] = trust.revoked[k];
  });
  const recipientsChanged = JSON.stringify((remote.recipients || []).slice().sort()) !== JSON.stringify(sortedRecipients)
    || JSON.stringify(remote.approved || null) !== JSON.stringify(approved)
    || JSON.stringify(remote.revoked || {}) !== JSON.stringify(revoked);
  const changed = dirty || recipientsChanged || !fs.existsSync(remoteFile);
  const meta = changed
    ? {
      rev: Math.max(remote.rev || 0, base.rev || 0) + 1,
      id: crypto.randomUUID(),
      history: uniqueIds([remote.id, base.id].concat(remote.history, base.history)),
      writer: device.name,
    }
    : { rev: remote.rev || 0, id: remote.id || '', history: remote.history, writer: remote.writer || '' };
  const bundle = JSON.stringify(Object.assign({ version: FORMAT_VERSION }, meta,
    { updated: changed ? now : (remote.updated || now), recipients: sortedRecipients, approved, revoked, items: result, deleted }));
  if (changed) {
    encrypt(remoteFile, sortedRecipients, bundle);
    copies.forEach((f) => {
      fs.rmSync(path.join(dir, f), { force: true });
      log.push(`충돌 사본 합침 ${f}`);
    });
  }
  encrypt(baseFile, [pub], bundle);

  if (addedRecipient) {
    log.unshift(`이 PC 공개 키를 recipients.txt 에 추가 (${pub})`);
  }
  trust.pending.forEach((e) => log.push(`승인 대기: ${describe(e)}${e.revoked ? ' (전에 승인을 취소한 키)' : ''}`));
  if (trust.pending.length) {
    log.push('승인하려면 사용자 확인 뒤 sync --approve <공개 키 앞부분 또는 기기 이름>. 모르는 PC 면 --remove 로 recipients.txt 에서 지움');
  }
  log.push(`승인된 PC: ${sortedRecipients.map((k) => approved[k].name || k.slice(0, 16)).join(', ')}`);
  log.push(`항목 ${Object.keys(result).length}개, 받는 PC ${sortedRecipients.length}대, rev ${meta.rev}`);
  return log.join('\n');
}

module.exports = { syncFolder, SyncFail, parseRecipients, resolveTrust, pickDevice, describe, deviceInfo };
