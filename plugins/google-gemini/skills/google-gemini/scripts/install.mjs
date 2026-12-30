#!/usr/bin/env node
// google-gemini 스킬을 모든 에이전트에 설치한다(원본 하나 + 링크).
//   node install.mjs            설치 · 갱신
//   node install.mjs --check    상태만 보기
//   node install.mjs --remove   설치한 것 지우기(링크와 설치본만, 저장소 원본은 그대로)
//   node install.mjs --dev      설치본 대신 저장소 폴더를 직접 링크(고치면 바로 반영. Antigravity 는 못 봄)
//
// 구조 (orca-cli 와 같음):
//   ~/.agents/skills/google-gemini          설치본(이 저장소 폴더의 복사본). Codex · Orca 등 .agents 규칙 에이전트가 읽음
//   ~/.claude/skills/google-gemini          → 설치본 (Windows 정션, 그 밖 심볼릭 링크)
//   ~/.codex/skills/google-gemini           → 설치본 (~/.codex 가 있을 때)
//   ~/.gemini/config/skills/google-gemini   → 설치본 (Antigravity agy · IDE)
//   ~/.gemini/antigravity-cli/skills/...    → 설치본 (Antigravity CLI)
// Antigravity 는 실제 경로가 홈 폴더 밖(예: D:\)인 링크를 건너뛴다. 그래서 설치본을 홈 안에 복사해 둔다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "google-gemini";
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const H = os.homedir();
const HUB = path.join(H, ".agents", "skills", NAME);
const MARK = ".installed-from";
const args = new Set(process.argv.slice(2));

const LINKS = [
  { agent: "Claude Code", dir: path.join(H, ".claude", "skills") },
  { agent: "Codex", dir: path.join(H, ".codex", "skills"), onlyIf: path.join(H, ".codex") },
  { agent: "Antigravity (agy · IDE)", dir: path.join(H, ".gemini", "config", "skills"), onlyIf: path.join(H, ".gemini") },
  { agent: "Antigravity CLI", dir: path.join(H, ".gemini", "antigravity-cli", "skills"), onlyIf: path.join(H, ".gemini", "antigravity-cli") },
];

const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const same = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
// Windows 정션은 lstat 에서 isSymbolicLink() 가 true 로 나온다(Node 20+). 실제 경로가 다르면 링크로 본다.
const isLink = (p) => { const s = lstat(p); return !!s && (s.isSymbolicLink() || !same(real(p), p)); };
const unlink = (p) => { try { fs.unlinkSync(p); } catch { fs.rmdirSync(p); } };
const mkLink = (target, p) => fs.symlinkSync(target, p, process.platform === "win32" ? "junction" : "dir");
const version = (d) => { try { return fs.readFileSync(path.join(d, "VERSION"), "utf8").trim(); } catch { return null; } };

const rows = [];
const say = (agent, p, state) => rows.push({ agent, path: p, state });

// 1) 설치본(HUB)
const hubState = () => {
  if (!lstat(HUB)) return "없음";
  if (isLink(HUB)) return `링크 → ${real(HUB)}`;
  return fs.existsSync(path.join(HUB, MARK)) ? `설치본 ${version(HUB)}` : "직접 만든 폴더(건드리지 않음)";
};

if (args.has("--check")) {
  say("설치본 (.agents · Codex · Orca)", HUB, hubState());
} else if (args.has("--remove")) {
  if (isLink(HUB)) { unlink(HUB); say("설치본", HUB, "링크 지움"); }
  else if (lstat(HUB) && fs.existsSync(path.join(HUB, MARK))) { fs.rmSync(HUB, { recursive: true, force: true }); say("설치본", HUB, "지움"); }
  else say("설치본", HUB, lstat(HUB) ? "직접 만든 폴더라 그대로 둠" : "없음");
} else if (!isLink(HUB) && same(real(SRC), real(HUB))) {
  say("설치본", HUB, "설치본에서 실행함(복사 생략)");
} else {
  fs.mkdirSync(path.dirname(HUB), { recursive: true });
  if (isLink(HUB)) unlink(HUB);
  else if (lstat(HUB)) {
    if (!fs.existsSync(path.join(HUB, MARK))) { console.error(`${HUB} 에 직접 만든 폴더가 있습니다. 옮기거나 지운 뒤 다시 실행하세요.`); process.exit(1); }
    fs.rmSync(HUB, { recursive: true, force: true });
  }
  if (args.has("--dev")) { mkLink(SRC, HUB); say("설치본", HUB, `저장소 직접 링크(--dev): ${SRC}. Antigravity 는 홈 밖 링크를 못 봄`); }
  else {
    fs.cpSync(SRC, HUB, { recursive: true, filter: (s) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(s) });
    fs.writeFileSync(path.join(HUB, MARK), `${SRC}\nversion ${version(SRC)}\ninstalled ${new Date().toISOString()}\n갱신: node "${path.join(SRC, "scripts", "install.mjs")}"\n`, "utf8");
    say("설치본", HUB, `복사함 ${version(SRC)}`);
  }
}

// 2) 각 에이전트 링크 → HUB
for (const t of LINKS) {
  const link = path.join(t.dir, NAME);
  if (t.onlyIf && !fs.existsSync(t.onlyIf)) { say(t.agent, link, "건너뜀(에이전트 없음)"); continue; }
  const st = lstat(link);
  const ok = st && isLink(link) && same(real(link), real(HUB));
  if (args.has("--check")) { say(t.agent, link, ok ? "연결됨" : st ? (isLink(link) ? `다른 곳 연결: ${real(link)}` : "링크 아닌 폴더 있음") : "없음"); continue; }
  if (args.has("--remove")) { if (st && isLink(link)) { unlink(link); say(t.agent, link, "지움"); } else say(t.agent, link, st ? "링크 아님(그대로 둠)" : "없음"); continue; }
  if (ok) { say(t.agent, link, "이미 연결됨"); continue; }
  if (st && !isLink(link)) { say(t.agent, link, "링크 아닌 폴더가 있어 건너뜀(직접 확인)"); continue; }
  if (st) unlink(link);
  fs.mkdirSync(t.dir, { recursive: true });
  mkLink(HUB, link);
  say(t.agent, link, "연결함");
}
console.log(JSON.stringify({ source: SRC, installed: HUB, links: rows }, null, 2));
