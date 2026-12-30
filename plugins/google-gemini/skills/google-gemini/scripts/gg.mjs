#!/usr/bin/env node
// google-gemini CLI: Gemini 웹 채팅 · Gemini Notebook(NotebookLM) · Antigravity(agy) 조회 · 연동 · 제어.
// 사용법: node gg.mjs help
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as R from "./lib/registry.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(HERE, "browser", "runner.mjs");
const VERSION = fs.readFileSync(path.join(HERE, "..", "VERSION"), "utf8").trim();

const HELP = `google-gemini ${VERSION}

Gemini 웹 채팅
  gemini chats [--limit 50]                      채팅 목록
  gemini gems                                    내가 만든 Gem 목록
  gemini read <채팅ID|URL> [--limit 50] [--json] 대화 내용(마크다운)
  gemini send (--new | --chat <ID|URL> | --gem <ID> | --topic <주제> [--dir <작업폴더>] [--summary "..."])
              (--prompt "..." | --prompt-file <파일>) [--upload <파일>]... [--image-out <png>] [--model "자동 모드"]
              [--timeout 600] [--no-wait]   (--no-wait · 시간 초과면 작업 탭을 열어 둔다. 다 받은 뒤 cleanup)
  gemini images <채팅ID|URL> --out <폴더> [--last N]   채팅의 생성 이미지 내려받기(원본 크기 PNG)

Gemini Notebook (notebook.google.com, NotebookLM)
  notebook list                                  노트북 목록
  notebook sources <노트북>                      소스 목록(종류 · 원본 링크)
  notebook source <노트북> <소스ID|제목> [--live] [--out <파일>] [--json]
                                                 소스 원문 마크다운(--live: 원본 Google Docs 를 export)
  notebook export <노트북> --out <폴더> [--snapshot]   모든 소스를 파일로(기본은 Docs 원본 export)
  notebook import <노트북> --dir <새 프로젝트 폴더> [--git] [--snapshot]
                                                 노트북으로 새 프로젝트 시작(docs/notebook/ 에 소스, 레지스트리 연결)
  notebook ask <노트북> (--prompt "..." | --prompt-file <파일>) [--timeout 180]  질문하고 답 받기
  notebook history <노트북>                                            노트북 채팅 기록
  notebook create --title "..."                                        새 노트북
  notebook add <노트북> (--text-file <파일> --title "..." | --url <URL> | --file <파일>...)  소스 추가
  studio list <노트북>                            스튜디오 결과물(보고서 · 마인드맵 등) 조회
  studio create <노트북> --kind <mindmap|report|slides|flashcards|quiz|infographic|comic|audio|video> [--prompt "주제"]

Antigravity (agy)
  agy projects                                   프로젝트 목록(폴더 · 대화 수)
  agy conversations [--project <ID|이름|폴더>] [--limit 30]
  agy read <대화ID> [--last N] [--tools] [--json]
  agy send (--prompt "..." | --prompt-file <파일>) [--topic <주제>] [--project <ID|이름>] [--conversation <ID>]
           [--dir <작업폴더>] [--model <모델>] [--mode plan|accept-edits] [--effort <수준>] [--new] [--summary "..."] [--timeout 600]

정리
  cleanup                                        열어 둔 google-gemini 작업 탭 닫기

<노트북> 은 ID, URL, 제목 어느 것이든 된다. 출력은 JSON(목록) 또는 마크다운(내용)이다.
삭제 명령은 없다. 쓰기(send · ask · create · add · studio create)는 명시적으로 부를 때만 일어난다.`;

// ---------- 인자 ----------
const REPEAT = new Set(["upload", "file"]);
function parse(argv) {
  const pos = [], o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : true;
      if (REPEAT.has(k)) (o[k] ??= []).push(v);
      else o[k] = v;
    } else pos.push(a);
  }
  return { pos, o };
}
const die = (msg, code = 2) => { process.stderr.write(`오류: ${msg}\n`); process.exit(code); };
const out = (x) => process.stdout.write((typeof x === "string" ? x : JSON.stringify(x, null, 2)) + (String(x).endsWith("\n") ? "" : "\n"));
const abs = (p) => path.resolve(String(p));
const promptOf = (o) => (o["prompt-file"] ? fs.readFileSync(abs(o["prompt-file"]), "utf8") : typeof o.prompt === "string" ? o.prompt : null);

// ---------- ego-browser ----------
function egoExe() {
  if (process.env.EGO_BROWSER) return process.env.EGO_BROWSER;
  const name = process.platform === "win32" ? "ego-browser.exe" : "ego-browser";
  const w = spawnSync(process.platform === "win32" ? "where" : "which", ["ego-browser"], { encoding: "utf8" });
  const hit = (w.stdout || "").split(/\r?\n/).map((s) => s.trim()).find((s) => s && fs.existsSync(s));
  if (hit) return hit;
  const guess = path.join(os.homedir(), ".local", "share", "ego", "active_version_dir", name);
  if (fs.existsSync(guess)) return guess;
  die("ego-browser 를 찾지 못했습니다. ego-browser 를 설치 · 실행하거나 EGO_BROWSER 에 경로를 넣으세요.");
}

function egoRound(job) {
  const dir = path.join(os.tmpdir(), "google-gemini");
  fs.mkdirSync(dir, { recursive: true });
  const id = crypto.randomBytes(4).toString("hex");
  const jobPath = path.join(dir, `${id}.job.json`);
  job.resultPath = path.join(dir, `${id}.result.json`).replace(/\\/g, "/");
  fs.writeFileSync(jobPath, JSON.stringify(job), "utf8");
  const url = pathToFileURL(RUNNER).href + "?job=" + encodeURIComponent(jobPath.replace(/\\/g, "/"));
  const r = spawnSync(egoExe(), ["nodejs", "-e", `await import('${url}')`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: (job.timeoutSec || 600) * 1000, windowsHide: true });
  let res = null;
  try { res = JSON.parse(fs.readFileSync(job.resultPath, "utf8")); } catch {}
  for (const f of [jobPath, job.resultPath]) try { fs.unlinkSync(f); } catch {}
  if (!res) res = { ok: false, error: "ego-browser 실행 결과가 없습니다", detail: ((r.stdout || "") + (r.stderr || "")).slice(-3000) };
  return res;
}

// 브라우저 작업 한 번: 작업용 탭 공간을 만들고, 끝나면 정리(task.finish)한다. 사용자의 탭은 닫지 않는다.
function browser(op, args = {}, { timeoutSec = 600 } = {}) {
  const space = `google-gemini ${op} ${crypto.randomBytes(2).toString("hex")}`;
  const res = egoRound({ op, args, space, timeoutSec });
  if (!res.handedOff && !res.keepOpen) egoRound({ op: "finish", space, timeoutSec: 60 });
  if (!res.ok) {
    if (res.handedOff) die(`${res.error} (ego-browser 에 '${space}' 공간을 넘겼습니다)`, 3);
    die(res.error + (res.detail ? `\n${res.detail}` : ""), 1);
  }
  return res.data;
}

// ---------- 노트북 지정 ----------
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
function notebookId(x) {
  if (!x) die("노트북(ID, URL, 제목)을 주세요");
  const m = String(x).match(UUID);
  if (m) return m[0];
  const list = browser("notebook.list");
  const hit = list.filter((n) => n.title === x);
  const loose = hit.length ? hit : list.filter((n) => n.title.includes(x));
  if (loose.length === 1) return loose[0].id;
  die(loose.length ? `제목이 여러 노트북과 맞습니다: ${loose.map((n) => `${n.title}(${n.id})`).join(", ")}` : `노트북을 찾지 못했습니다: ${x}`);
}

// ---------- 출력 형식 ----------
function geminiMd(c) {
  const lines = [`# Gemini 채팅 ${c.id}`, "", c.url, ""];
  for (const t of c.turns) {
    lines.push(`## 사용자${t.time ? ` (${t.time})` : ""}`, "", t.user, "", "## Gemini", "", t.answer || "(답 없음)");
    if (t.imageCount) lines.push("", `(이미지 ${t.imageCount}개: gemini images 로 내려받기)`);
    lines.push("");
  }
  return lines.join("\n");
}
function agyMd(c) {
  const lines = [`# Antigravity 대화 ${c.id}`, ""];
  for (const t of c.turns) {
    lines.push(`## ${t.role === "user" ? "사용자" : `에이전트${t.model ? ` (${t.model})` : ""}`} ${t.time || ""}`, "");
    if (t.text) lines.push(t.text, "");
    if (t.tools) lines.push(`도구: ${t.tools.join(", ")}`, "");
  }
  return lines.join("\n");
}

// ---------- 명령 ----------
async function main() {
  const [area, cmd, ...rest] = process.argv.slice(2);
  const { pos, o } = parse(rest);
  if (!area || area === "help" || area === "--help" || o.help) return out(HELP);
  if (area === "version" || area === "--version") return out(VERSION);
  if (area === "cleanup") {
    const r = egoRound({ op: "cleanup", space: "-", timeoutSec: 120 });
    if (!r.ok) die(r.error || "정리 실패", 1);
    return out(r.data);
  }

  if (area === "gemini") {
    if (cmd === "chats") return out(browser("gemini.chats", { limit: Number(o.limit) || 50 }));
    if (cmd === "gems") return out(browser("gemini.gems"));
    if (cmd === "read") {
      if (!pos[0]) die("채팅 ID 또는 URL 을 주세요");
      const c = browser("gemini.read", { chat: pos[0], limit: Number(o.limit) || 50 });
      return out(o.json ? c : geminiMd(c));
    }
    if (cmd === "send") {
      const prompt = promptOf(o);
      if (!prompt) die("--prompt 또는 --prompt-file 이 필요합니다");
      let chat = o.chat || (o.new ? "new" : null);
      let reg = null, ent = null;
      if (o.topic) {
        reg = R.load();
        ent = R.entry(reg, R.workspaceRoot(o.dir || process.cwd()));
        chat ??= ent.topics[o.topic]?.gemini?.chatUrl || ent.geminiHome || "new";
      }
      if (!chat && !o.gem) die("--new, --chat, --gem, --topic 중 하나가 필요합니다");
      const r = browser("gemini.send", {
        chat, gem: o.gem || null, prompt, uploads: (o.upload || []).map(abs),
        imageOut: o["image-out"] ? abs(o["image-out"]).replace(/\\/g, "/") : null, wantImage: !!o["image-out"], timeoutSec: Number(o.timeout) || 600,
        noWait: !!o["no-wait"], model: typeof o.model === "string" ? o.model : null,
      }, { timeoutSec: (Number(o.timeout) || 600) + 180 });
      if (reg && r.id) {
        const t = (ent.topics[o.topic] ??= {});
        t.gemini = { chatUrl: r.url, lastUsed: R.today() };
        if (o.summary) t.summary = o.summary;
        R.save(reg);
      }
      return out(r);
    }
    if (cmd === "images") {
      if (!pos[0] || !o.out) die("사용법: gemini images <채팅> --out <폴더>");
      return out(browser("gemini.images", { chat: pos[0], dir: abs(o.out).replace(/\\/g, "/"), last: Number(o.last) || 0 }));
    }
  }

  if (area === "notebook") {
    if (cmd === "list") return out(browser("notebook.list"));
    if (cmd === "sources") return out(browser("notebook.get", { notebook: notebookId(pos[0]) }));
    if (cmd === "source") {
      if (!pos[1]) die("사용법: notebook source <노트북> <소스ID|제목>");
      const s = browser("notebook.source", { notebook: notebookId(pos[0]), source: pos[1], live: !!o.live });
      if (o.out) { fs.mkdirSync(path.dirname(abs(o.out)), { recursive: true }); fs.writeFileSync(abs(o.out), s.markdown, "utf8"); delete s.markdown; s.file = abs(o.out); return out(s); }
      return out(o.json ? s : s.markdown);
    }
    if (cmd === "export" || cmd === "import") {
      const id = notebookId(pos[0]);
      const target = cmd === "import" ? o.dir : o.out;
      if (!target || target === true) die(cmd === "import" ? "--dir <새 프로젝트 폴더> 가 필요합니다" : "--out <폴더> 가 필요합니다");
      const root = abs(target);
      const dir = cmd === "import" ? path.join(root, "docs", "notebook") : root;
      const r = browser("notebook.export", { notebook: id, dir, live: !o.snapshot }, { timeoutSec: 1200 });
      if (cmd === "import") {
        const readme = path.join(root, "README.md");
        if (!fs.existsSync(readme)) {
          fs.writeFileSync(readme, `# ${r.notebook.title}\n\n이 프로젝트는 Gemini Notebook [${r.notebook.title}](${r.notebook.url}) 에서 시작했다.\n기획 문서는 [docs/notebook/](docs/notebook/README.md) 에 있다.\n`, "utf8");
        }
        const reg = R.load();
        const ent = R.entry(reg, root);
        ent.geminiHome ??= `https://gemini.google.com/notebook/${id}`;
        ent.notebookId = id;
        R.save(reg);
        r.registry = { key: R.normKey(root), geminiHome: ent.geminiHome };
        if (o.git) {
          const git = (...a) => spawnSync("git", ["-C", root, ...a], { encoding: "utf8" });
          if (git("rev-parse", "--git-dir").status !== 0) git("init");
          git("add", "README.md", "docs/notebook");
          const c = git("commit", "-m", `${r.notebook.title}: Gemini Notebook 기획 문서 가져오기`);
          r.git = c.status === 0 ? "committed" : (c.stdout + c.stderr).trim().slice(0, 300);
        }
        r.project = root;
      }
      return out(r);
    }
    if (cmd === "ask") {
      const q = promptOf(o);
      if (!q) die("--prompt 또는 --prompt-file 이 필요합니다");
      return out(browser("notebook.ask", { notebook: notebookId(pos[0]), question: q, timeoutSec: Number(o.timeout) || 180 }));
    }
    if (cmd === "history") return out(browser("notebook.history", { notebook: notebookId(pos[0]) }));
    if (cmd === "create") {
      if (!o.title || o.title === true) die("--title 이 필요합니다");
      return out(browser("notebook.create", { title: o.title }));
    }
    if (cmd === "add") {
      const nb = notebookId(pos[0]);
      if (o["text-file"]) {
        if (!o.title || o.title === true) die("--title 이 필요합니다");
        return out(browser("notebook.addText", { notebook: nb, title: o.title, content: fs.readFileSync(abs(o["text-file"]), "utf8") }));
      }
      if (o.url) return out(browser("notebook.addUrl", { notebook: nb, url: o.url }));
      if (o.file) return out(browser("notebook.addFile", { notebook: nb, files: o.file.map(abs) }));
      die("--text-file, --url, --file 중 하나가 필요합니다");
    }
  }

  if (area === "studio") {
    if (cmd === "list") return out(browser("studio.list", { notebook: notebookId(pos[0]) }));
    if (cmd === "create") {
      if (!o.kind || o.kind === true) die("--kind 가 필요합니다");
      return out(browser("studio.create", { notebook: notebookId(pos[0]), kind: o.kind, prompt: promptOf(o), timeoutSec: Number(o.timeout) || 300 }, { timeoutSec: 900 }));
    }
  }

  if (area === "agy") {
    const A = await import("./lib/agy.mjs");
    if (cmd === "projects") return out(A.projects());
    if (cmd === "conversations") return out(A.conversations({ project: o.project || null, limit: Number(o.limit) || 30 }));
    if (cmd === "read") {
      if (!pos[0]) die("대화 ID 를 주세요");
      const c = A.read(pos[0], { tools: !!o.tools, last: Number(o.last) || 0 });
      return out(o.json ? c : agyMd(c));
    }
    if (cmd === "send") {
      const r = A.send({
        prompt: promptOf(o), dir: o.dir ? abs(o.dir) : process.cwd(), topic: o.topic || null, project: o.project || null,
        conversation: o.conversation || null, model: o.model || null, mode: o.mode || "plan", effort: o.effort || null,
        timeoutSec: Number(o.timeout) || 600, fresh: !!o.new, summary: o.summary || null,
      });
      return out(r);
    }
  }
  die(`모르는 명령: ${[area, cmd].filter(Boolean).join(" ")} (node gg.mjs help)`);
}

main().catch((e) => die(e.message, 1));
