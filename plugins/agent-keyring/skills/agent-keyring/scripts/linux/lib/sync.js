'use strict';
// 리눅스 동기화 엔진. macOS sync.js · Windows sync.ps1 과 같은 형식 · 규칙으로 저장소 항목과 동기화 위치의 암호화 파일을 3방향 병합한다.
// 동기화 위치: secrets.json.age(전체 항목, 승인된 PC 공개 키로만 암호화) · recipients.txt(PC 별 공개 키와 기기 이름 · OS · 추가 일시)
// base 파일: 마지막으로 동기화한 내용(이 PC 공개 키로만 암호화). 병합 기준
// 값 · 비밀 키는 age 의 표준 입력으로만 넘기고 출력 · 인자 · 파일(암호화 파일 제외)에 남기지 않는다
// 묶음 형식(version 2), 승인 목록(approved · revoked), 안전 병합, 충돌 사본 합치기, 삭제 표시 90일은 macOS sync.js 주석 참고
// 동기화는 양자 내성 키만 쓴다. X25519 로만 암호화된 예전 형식 원격 파일 · base · 충돌 사본은 버리고 다시 만든다
// 출력: 처리 요약(합니다체)과 끝 안내(승인 대기 · 승인 요청, 마지막 줄은 질문)를 따로 돌려준다. 끝 안내는 keyring.js 가 맨 끝에 출력한다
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
    fail(`복호화하지 못했습니다 (${file}): ${r.err.trim()}`);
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
    fail(`암호화하지 못했습니다 (${file}): ${r.err.trim()}`);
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

/** 출력에 쓰는 공개 키 앞부분(16자). --approve · --remove 에 그대로 넣어 고를 수 있다(… 제외) */
function shortKey(key) {
  return String(key || '').slice(0, 16) + '…';
}

/**
 * 끝 글자에 받침이 있는지(조사 을/를 · 이/가 고르기). 한글은 정확하고, 숫자는 읽는 소리로, 영문은 l · m · n · ng 로 끝나면 받침으로 본다
 * @param {string} word 기기 이름 등
 * @return {boolean}
 */
function hasFinal(word) {
  const m = String(word || '').match(/([가-힣A-Za-z0-9]+)[^가-힣A-Za-z0-9]*$/);
  if (!m) {
    return false;
  }
  const w = m[1];
  const c = w.charCodeAt(w.length - 1);
  if (c >= 0xAC00 && c <= 0xD7A3) {
    return (c - 0xAC00) % 28 !== 0;
  }
  if (/[0-9]$/.test(w)) {
    return '013678'.indexOf(w.slice(-1)) >= 0;
  }
  return /(l|m|n|ng)$/i.test(w);
}

/** 단어 뒤에 한 칸 띄우고 목적격 조사(을/를)를 붙임. 예: "ROG 를" */
function withObj(word) {
  return `${word} ${hasFinal(word) ? '을' : '를'}`;
}

/** 단어 뒤에 한 칸 띄우고 주격 조사(이/가)를 붙임 */
function withSubj(word) {
  return `${word} ${hasFinal(word) ? '이' : '가'}`;
}

/** 단어 뒤에 한 칸 띄우고 보조사(은/는)를 붙임 */
function withTopic(word) {
  return `${word} ${hasFinal(word) ? '은' : '는'}`;
}

/** 이 PC 의 시간대 약칭(KST 등). 처음 쓸 때 한 번 읽음 */
let tzName = null;

/**
 * UTC ISO 시각을 이 PC 의 현지 시각 "YYYY-MM-DD HH:MM <시간대>" 로. 읽을 수 없으면 원래 값.
 * 시간대는 date +%Z(macOS 와 같음), 비었으면 UTC 차이(예: UTC+09:00)
 * @param {string} iso recipients.txt 의 added 값
 * @return {string}
 */
function localTime(iso) {
  const d = new Date(iso || '');
  if (!iso || isNaN(d.getTime())) {
    return iso || '모름';
  }
  const p = (n) => ('0' + n).slice(-2);
  if (tzName === null) {
    tzName = run('date', ['+%Z']).out.trim();
    if (!tzName) {
      const off = -d.getTimezoneOffset();
      tzName = `UTC${off < 0 ? '-' : '+'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
    }
  }
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} ${tzName}`;
}

/** 사람이 읽는 PC 설명 한 줄: 기기 이름 · OS · 요청 시각 · 키 앞부분 */
function describe(e) {
  return `${e.name || '(이름 없음)'} · ${e.os || 'OS 모름'} · 요청 ${localTime(e.added)} · 키 ${shortKey(e.key)}`;
}

/** 문장에 쓰는 PC 이름. 이름이 없으면 키 앞부분 */
function label(e) {
  return e.name || shortKey(e.key);
}

function pickDevice(cands, sel) {
  const s = String(sel || '').trim();
  if (!s) {
    return { error: '고르는 값이 비어 있습니다.' };
  }
  let hits = cands.filter((c) => c.key === s);
  if (!hits.length && s.startsWith('age1') && s.length >= 10) {
    hits = cands.filter((c) => c.key.startsWith(s));
  }
  if (!hits.length) {
    hits = cands.filter((c) => c.name && c.name.toLowerCase() === s.toLowerCase());
  }
  if (!hits.length) {
    return { error: '맞는 PC 가 없습니다.' };
  }
  if (hits.length > 1) {
    return {
      error: `여러 PC 가 맞습니다 (${hits.map((h) => h.key.slice(0, 16)).join(', ')}). 공개 키 앞부분을 더 길게 주십시오.`,
    };
  }
  return { entry: hits[0] };
}

/**
 * 승인 목록을 정하고 --approve · --remove 를 반영한다. 규칙은 macOS sync.js resolveTrust 와 같다
 * @return {{approved: object, revoked: object, pending: object[], removedKeys: string[], approvedNow: object[], errors: string[],
 *   log: string[]}} approvedNow: 이번에 승인한 PC(끝 안내에 씀)
 */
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
      log.push(`승인 목록이 없는 이전 형식 파일입니다. 지금 받는 PC ${keys.length}대를 승인된 것으로 봅니다.`);
    }
  }
  if (!approved[o.self.key]) {
    approved[o.self.key] = record(o.self.key, o.writer);
    delete revoked[o.self.key];
    if (o.remoteExists && remote.approved) {
      log.push(`${withObj(o.writer)} 승인 목록에 넣었습니다 (원격 파일을 읽을 수 있음).`);
    }
  }
  const pendingOf = () => o.entries.filter((e) => !approved[e.key]);
  const approvedNow = [];
  (o.approve || []).forEach((sel) => {
    const m = pickDevice(pendingOf(), sel);
    if (m.error) {
      errors.push(`승인하지 못했습니다 (${sel}): ${m.error}`);
      return;
    }
    approved[m.entry.key] = record(m.entry.key, o.writer);
    delete revoked[m.entry.key];
    approvedNow.push(m.entry);
    log.push(`${withObj(label(m.entry))} 승인했습니다.`);
  });
  const removedKeys = [];
  (o.remove || []).forEach((sel) => {
    const cands = Object.keys(approved).sort().map((k) => ({
      key: k, name: approved[k].name || '', os: approved[k].os || '', added: approved[k].added || '',
    })).concat(pendingOf().filter((e) => removedKeys.indexOf(e.key) < 0));
    const m = pickDevice(cands, sel);
    if (m.error) {
      errors.push(`거절하거나 승인을 취소하지 못했습니다 (${sel}): ${m.error}`);
      return;
    }
    if (m.entry.key === o.self.key) {
      errors.push(`거절하거나 승인을 취소하지 못했습니다 (${sel}): ${withTopic(o.writer)} 자기 자신을 뺄 수 없습니다. `
        + '다른 PC 에서 빼십시오.');
      return;
    }
    // 승인 대기 중이던 PC 면 거절, 승인된 PC 면 승인 취소
    const wasApproved = !!approved[m.entry.key];
    delete approved[m.entry.key];
    revoked[m.entry.key] = o.now;
    removedKeys.push(m.entry.key);
    const i = infoOf(m.entry.key);
    const name = label({ key: m.entry.key, name: m.entry.name || i.name });
    log.push(wasApproved
      ? `${name} 의 승인을 취소했습니다. 다음 동기화부터 항목을 받지 못합니다.`
      : `${name} 의 승인 요청을 거절하고 요청 목록에서 지웠습니다.`);
  });
  const pending = pendingOf().filter((e) => removedKeys.indexOf(e.key) < 0)
    .map((e) => Object.assign({}, e, { revoked: !!revoked[e.key] }));
  return { approved, revoked, pending, removedKeys, approvedNow, errors, log };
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
 * 이 PC 가 승인을 기다릴 때의 끝 안내. 마지막 줄은 에이전트가 사용자에게 물을 질문이다
 * @param {object} self recipients.txt 의 이 PC 항목
 * @return {string} "동기화 승인 대기 1건" 제목 · 기기 줄 · 빈 줄 · 질문
 */
function waitingTail(self) {
  return [
    '동기화 승인 대기 1건',
    `  ${describe(self)}`,
    '',
    `${label(self)} 에서 다시 동기화하시겠습니까?`,
  ].join('\n');
}

/**
 * 승인된 PC 의 끝 안내. 이번에 승인한 PC 가 할 일, 그 뒤 승인 요청 목록과 질문(요청이 있을 때)
 * @param {object[]} pending 승인을 기다리는 PC ({key, name, os, added, revoked})
 * @param {object[]} approvedNow 이번에 승인한 PC
 * @return {string} 없으면 빈 문자열. 요청이 1건이면 승인 여부를, 2건 이상이면 번호를 묻는다
 */
function requestTail(pending, approvedNow) {
  const out = [];
  if (approvedNow.length) {
    out.push(`${approvedNow.map(label).join(', ')} 에서 다시 "키링 동기화해줘" 하면 항목을 받습니다.`);
  }
  if (!pending.length) {
    return out.join('\n');
  }
  if (out.length) {
    out.push('');
  }
  const many = pending.length > 1;
  out.push(`동기화 승인 요청 ${pending.length}건`);
  pending.forEach((e, i) => {
    out.push(`  ${many ? `${i + 1}. ` : ''}${describe(e)}`);
    if (e.revoked) {
      out.push(`${many ? '     ' : '  '}주의: 전에 승인을 취소한 PC 입니다.`);
    }
  });
  out.push('', '승인하면 요청하는 PC 에 키링을 동기화합니다.');
  if (many) {
    out.push('승인할 번호를 고르십시오 (예: 1 · 1,2 · 전체). 거절하려면 번호 뒤에 "거절" 을 붙입니다 (예: 2 거절).',
      '고르지 않은 요청은 대기 상태로 남습니다.');
  } else {
    out.push(`${withObj(label(pending[0]))} 승인하시겠습니까? (승인 / 거절 / 나중에)`);
  }
  return out.join('\n');
}

/**
 * 동기화한다
 * @param {object} o dir(동기화 폴더) · baseFile · approve · remove(고르는 값 목록) · store · identity(age 비밀 키) · filter(정규식, 시험용)
 * @return {{log: string, tail: string}} log: 처리 요약(비었으면 빈 문자열), tail: 끝 안내(없으면 빈 문자열).
 *   tail 이 "동기화 승인 대기 " 로 시작하면 이 PC 가 승인을 기다리는 것
 */
function syncFolder(o) {
  const { dir, baseFile, store, identity } = o;
  const approveSel = o.approve || [];
  const removeSel = o.remove || [];
  const filter = o.filter || null;
  const device = deviceInfo();
  const pub = run('age-keygen', ['-y'], identity + '\n').out.trim();
  if (!pub.startsWith('age1')) {
    fail('age 공개 키를 만들지 못했습니다.');
  }
  if (!pub.startsWith('age1pq1')) {
    fail(`${device.name} 의 age 키가 예전 형식(X25519)입니다. 동기화는 양자 내성 키만 씁니다.`);
  }
  const remoteFile = path.join(dir, REMOTE_NAME);
  if (fs.existsSync(baseFile) && !fs.existsSync(remoteFile)) {
    fail(`원격 파일(${REMOTE_NAME})이 없습니다. 클라우드 앱이 아직 받지 않았거나 지워졌을 수 있습니다. `
      + '동기화 폴더 · 저장소를 확인한 뒤 다시 실행하십시오. '
      + `${device.name} 의 항목으로 처음부터 다시 올리려면 설정 폴더의 sync-base.age 를 지운 뒤 동기화하십시오.`);
  }
  // 예전 형식 파일 버리기. 원격을 버리면 base 도 함께 버린다(까닭은 macOS sync.js 같은 자리 주석)
  const discarded = [];
  if (oldFormat(remoteFile)) {
    fs.rmSync(remoteFile, { force: true });
    fs.rmSync(baseFile, { force: true });
    discarded.push(`예전 형식(X25519) 원격 파일을 버렸습니다: ${REMOTE_NAME}. `
      + `${device.name} 의 항목으로 양자 내성 키 암호화 파일을 다시 만듭니다.`);
  } else if (oldFormat(baseFile)) {
    fs.rmSync(baseFile, { force: true });
    discarded.push('예전 형식(X25519) base 를 버렸습니다. 원격과 처음 동기화하듯 병합합니다.');
  }
  fs.readdirSync(dir)
    .filter((f) => f !== REMOTE_NAME && COPY_PATTERN.test(f) && oldFormat(path.join(dir, f)))
    .sort()
    .forEach((f) => {
      fs.rmSync(path.join(dir, f), { force: true });
      discarded.push(`예전 형식(X25519) 충돌 사본을 버렸습니다: ${f}`);
    });
  const now = nowIso();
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
    // 이 PC 가 승인되기 전에 암호화된 파일. 덮어쓰면 다른 PC 의 항목을 잃으므로 공개 키만 올리고 멈춤.
    //   승인 · 거절은 원격 파일을 읽을 수 있는 승인된 PC 에서만 한다
    const notes = approveSel.length || removeSel.length
      ? [`${withTopic(device.name)} 아직 승인되지 않아 승인 · 거절을 할 수 없습니다. 승인된 PC 에서 하십시오.`]
      : [];
    return { log: discarded.concat(notes).join('\n'), tail: waitingTail(selfEntry) };
  }
  const log = discarded.slice();
  const copies = [];
  fs.readdirSync(dir).filter((f) => f !== REMOTE_NAME && COPY_PATTERN.test(f)).sort().forEach((f) => {
    const copy = decrypt(path.join(dir, f), identity, true);
    if (!copy) {
      log.push(`충돌 사본을 읽지 못해 남겨 둡니다: ${f}`);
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
    trust.pending.forEach((e) => lines.push(`  승인 요청: ${describe(e)}`));
    Object.keys(trust.approved).forEach((k) => lines.push(`  승인된 PC: ${describe(Object.assign({ key: k }, trust.approved[k]))}`));
    fail(lines.join('\n'));
  }
  trust.log.forEach((l) => log.push(l));
  const oldKeys = Array.from(new Set(Object.keys(trust.approved).concat(trust.pending.map((e) => e.key))))
    .filter((k) => !k.startsWith('age1pq1')).sort();
  oldKeys.forEach((k) => {
    const info = trust.approved[k] || trust.pending.find((e) => e.key === k) || {};
    delete trust.approved[k];
    log.push(`예전 형식(X25519) 키라 승인 목록에서 뺐습니다: ${describe({
      key: k, name: info.name || '', os: info.os || '', added: info.added || '',
    })}. 그 PC 에서 다시 동기화하면 양자 내성 키로 승인을 다시 요청합니다.`);
  });
  trust.pending = trust.pending.filter((e) => e.key.startsWith('age1pq1'));
  const dropKeys = trust.removedKeys.concat(oldKeys);
  if (dropKeys.length) {
    fs.writeFileSync(recipientsFile, removeEntries(recipientsText, dropKeys));
  }

  const linked = !base.id || remote.id === base.id || remote.history.includes(base.id);
  const safe = copies.length > 0 || (fs.existsSync(remoteFile) && !linked);
  if (safe) {
    log.push(`안전 병합: 원격 파일이 ${withSubj(device.name)} 마지막으로 본 것과 이어지지 않습니다`
      + '(클라우드 미반영 · 동시 쓰기 · 충돌 사본). '
      + '양쪽 항목을 모두 남기고, 같은 이름은 최근 수정 값을 쓰며, 삭제는 그 뒤에 수정되지 않은 항목에만 반영합니다.');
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
        log.push(`충돌 ${n}: ${take === 'local' ? `${device.name} 의` : '원격'} 값을 씁니다 (최근 수정 우선).`);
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
        log.push(`충돌 ${n}: ${take === 'local' ? `${device.name} 의` : '원격'} 값을 씁니다 (최근 수정 · 삭제보다 남은 값 우선).`);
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
        log.push(`올렸습니다: ${n}`);
        dirty = true;
      }
    } else if (take === 'delete-up') {
      deleted[n] = now;
      if (R) {
        log.push(`삭제를 올렸습니다: ${n}`);
        dirty = true;
      }
    } else if (take === 'remote') {
      if (writeLocal(n, R)) {
        result[n] = R;
        delete deleted[n];
        log.push(`받았습니다: ${n}`);
      } else {
        result[n] = L || R;
        log.push(`받지 못했습니다: ${n} (사용자 이름 · 웹사이트 · 메모에 줄바꿈이 있거나 저장을 확인하지 못함)`);
      }
    } else if (take === 'delete') {
      try {
        store.remove(n);
      } catch (e) {
        log.push(`삭제를 받지 못했습니다: ${n} (${e.message})`);
      }
      log.push(`삭제를 받았습니다: ${n}`);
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
      log.push(`충돌 사본을 합쳤습니다: ${f}`);
    });
  }
  encrypt(baseFile, [pub], bundle);

  if (addedRecipient) {
    log.unshift(`${device.name} 의 공개 키를 recipients.txt 에 올렸습니다 (${shortKey(pub)}).`);
  }
  log.push(`승인된 PC: ${sortedRecipients.map((k) => label({ key: k, name: approved[k].name })).join(', ')}`);
  log.push(`항목 ${Object.keys(result).length}개 · 받는 PC ${sortedRecipients.length}대 · rev ${meta.rev}`);
  // 승인을 기다리는 PC 는 끝 안내로 보여 주고 승인 여부를 묻는다(스스로 승인하지 않음)
  return { log: log.join('\n'), tail: requestTail(trust.pending, trust.approvedNow) };
}

module.exports = { syncFolder, SyncFail, parseRecipients, resolveTrust, pickDevice, describe, deviceInfo };
