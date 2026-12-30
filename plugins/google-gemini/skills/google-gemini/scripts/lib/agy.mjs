// Antigravity(agy CLI) 프로젝트 · 대화 조회와 작업 보내기. 브라우저를 쓰지 않는다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import * as R from "./registry.mjs";

const HOME = os.homedir();
const GEM = path.join(HOME, ".gemini");
const DATA_DIRS = [
  { app: "antigravity", dir: path.join(GEM, "antigravity") },
  { app: "antigravity-cli", dir: path.join(GEM, "antigravity-cli") },
];
const PROJ_DIR = path.join(GEM, "config", "projects");

export function agyExe() {
  const c = [];
  if (process.env.AGY_BIN) c.push(process.env.AGY_BIN);
  if (process.platform === "win32") {
    c.push(path.join(process.env.LOCALAPPDATA || "", "agy", "bin", "agy.exe"), path.join(GEM, "bin", "agy.exe"));
  } else {
    c.push(path.join(HOME, ".local", "bin", "agy"), path.join(GEM, "bin", "agy"));
  }
  for (const p of c) if (p && fs.existsSync(p)) return p;
  const w = spawnSync(process.platform === "win32" ? "where" : "which", ["agy"], { encoding: "utf8" });
  const hit = (w.stdout || "").split(/\r?\n/).find(Boolean);
  if (hit) return hit.trim();
  throw new Error("agy 를 찾지 못했습니다. 설치: https://antigravity.google/cli (Windows: curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd)");
}

const folderOf = (j) =>
  (j?.projectResources?.resources || []).map((r) => r.folderUri || r.gitFolder?.folderUri).filter(Boolean).map((u) => decodeURIComponent(u).replace(/^file:\/\/\/?/, ""));

export function projects() {
  if (!fs.existsSync(PROJ_DIR)) return [];
  let convs = [];
  try { convs = conversations({ limit: 0 }); } catch {}
  return fs.readdirSync(PROJ_DIR).filter((f) => f.endsWith(".json")).map((f) => {
    const j = JSON.parse(fs.readFileSync(path.join(PROJ_DIR, f), "utf8").replace(/^﻿/, ""));
    const mine = convs.filter((c) => c.project === j.id);
    return { id: j.id, name: j.name, folders: folderOf(j), conversations: mine.length, lastActive: mine[0]?.updated ?? null };
  });
}

function findProjectByFolder(root) {
  const key = R.normKey(root);
  const hits = [];
  if (!fs.existsSync(PROJ_DIR)) return null;
  for (const f of fs.readdirSync(PROJ_DIR).filter((x) => x.endsWith(".json"))) {
    const j = JSON.parse(fs.readFileSync(path.join(PROJ_DIR, f), "utf8").replace(/^﻿/, ""));
    const folders = folderOf(j);
    if (folders.some((u) => R.normKey(u) === key)) hits.push({ id: j.id, name: j.name, n: folders.length });
  }
  hits.sort((a, b) => a.n - b.n);
  return hits[0] || null;
}

export function resolveProject(p) {
  if (!p) return null;
  if (fs.existsSync(path.join(PROJ_DIR, `${p}.json`))) return p;
  const byName = projects().find((x) => x.name === p);
  if (byName) return byName.id;
  const byFolder = findProjectByFolder(p);
  if (byFolder) return byFolder.id;
  throw new Error(`Antigravity 프로젝트를 찾지 못했습니다: ${p} (agy projects 로 확인)`);
}

let sqlite = null;
async function loadSqlite() {
  if (sqlite !== null) return sqlite;
  try { sqlite = await import("node:sqlite"); } catch { sqlite = false; }
  return sqlite;
}
await loadSqlite();

export function conversations({ project = null, limit = 30 } = {}) {
  const rows = [];
  if (!sqlite) throw new Error("대화 목록에는 Node 22.5 이상(node:sqlite)이 필요합니다. 대신 `agy conversations list` 를 쓰세요.");
  for (const d of DATA_DIRS) {
    const db = path.join(d.dir, "conversation_summaries.db");
    if (!fs.existsSync(db)) continue;
    const h = new sqlite.DatabaseSync(db, { readOnly: true });
    try {
      const st = h.prepare("select conversation_id, title, step_count, last_modified_time, workspace_uris, status, project_id, parent_conversation_id from conversation_summaries");
      for (const r of st.all()) {
        if (r.parent_conversation_id) continue; // 하위 에이전트 대화는 숨긴다
        let ws = [];
        try { ws = JSON.parse(r.workspace_uris).map((u) => decodeURIComponent(u).replace(/^file:\/\/\/?/, "")); } catch {}
        rows.push({ id: r.conversation_id, title: r.title, project: r.project_id || null, workspaces: ws, steps: Number(r.step_count), updated: new Date(String(r.last_modified_time).replace(" ", "T").replace(/(\.\d{3})\d*/, "$1")).toISOString(), status: String(r.status).replace("CASCADE_RUN_STATUS_", "").toLowerCase(), app: d.app });
      }
    } finally { h.close(); }
  }
  // 앱과 CLI 가 같은 대화를 함께 색인하는 일이 있다. ID 로 하나만 남긴다(최신 것).
  rows.sort((a, b) => b.updated.localeCompare(a.updated) || b.steps - a.steps);
  const seen = new Set();
  let out = rows.filter((r) => (seen.has(r.id) ? false : seen.add(r.id)));
  if (project) {
    const id = resolveProject(project);
    out = out.filter((r) => r.project === id);
  }
  out.sort((a, b) => b.updated.localeCompare(a.updated));
  return limit ? out.slice(0, limit) : out;
}

function transcriptPath(id) {
  for (const d of DATA_DIRS) {
    const base = path.join(d.dir, "brain", id, ".system_generated", "logs");
    for (const f of ["transcript_full.jsonl", "transcript.jsonl"]) {
      const p = path.join(base, f);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

const stripUser = (s) => {
  const m = String(s || "").match(/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/);
  return (m ? m[1] : String(s || "")).trim();
};

// 대화 내용: 사용자 요청과 에이전트 답만 (tools=true 면 도구 호출 이름도)
export function read(id, { tools = false, last = 0 } = {}) {
  const p = transcriptPath(id);
  if (!p) throw new Error(`대화 기록을 찾지 못했습니다: ${id}`);
  const turns = [];
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let s;
    try { s = JSON.parse(line); } catch { continue; }
    if (s.type === "USER_INPUT") turns.push({ role: "user", time: s.created_at, text: stripUser(s.content) });
    else if (s.type === "PLANNER_RESPONSE") {
      const t = { role: "agent", time: s.created_at, model: s.model, text: (s.content || "").trim() };
      if (tools && s.tool_calls?.length) t.tools = s.tool_calls.map((c) => c.name);
      if (t.text || t.tools) turns.push(t);
    }
  }
  return { id, file: p, turns: last ? turns.slice(-last) : turns };
}

function startAppIfNeeded() {
  if (process.platform !== "win32") return "n/a";
  const ps = spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" });
  if (/"Antigravity( IDE)?\.exe"/i.test(ps.stdout || "")) return "running";
  const la = process.env.LOCALAPPDATA || "";
  const exe = [path.join(la, "Programs", "Antigravity", "Antigravity.exe"), path.join(la, "Programs", "Antigravity IDE", "Antigravity IDE.exe")].find((x) => fs.existsSync(x));
  if (!exe) return "missing";
  spawn(exe, [], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  for (let i = 0; i < 60; i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    const t = spawnSync("tasklist", ["/FI", "IMAGENAME eq language_server*", "/FO", "CSV", "/NH"], { encoding: "utf8" });
    if (/language_server/i.test(t.stdout || "")) return `started ${path.basename(exe)}`;
  }
  return `started ${path.basename(exe)} (language server not seen after 60 s)`;
}

function runAgy(args, cwd, timeoutSec) {
  const r = spawnSync(agyExe(), args, { cwd, encoding: "utf8", timeout: (timeoutSec + 60) * 1000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const out = (r.stdout || "") + (r.stderr || "");
  const line = out.split(/\r?\n/).filter((l) => l.trimStart().startsWith('{"conversation_id"')).pop();
  if (!line) return { status: "NO_JSON", raw: out.slice(-4000) };
  return JSON.parse(line);
}

// 작업 보내기. topic 이 있으면 레지스트리에서 그 주제의 대화를 이어 쓴다.
export function send({ prompt, dir = process.cwd(), topic = null, project = null, conversation = null, model = null, mode = "plan", effort = null, timeoutSec = 600, fresh = false, summary = null }) {
  if (!prompt) throw new Error("보낼 내용(--prompt 또는 --prompt-file)이 없습니다");
  if (!["plan", "accept-edits"].includes(mode)) throw new Error("--mode 는 plan 또는 accept-edits 만 받습니다(auto 는 agy 를 직접 쓰세요)");
  const app = startAppIfNeeded();
  const root = R.workspaceRoot(dir);
  const reg = R.load();
  const e = R.entry(reg, root);
  let projId = project ? resolveProject(project) : null;
  if (!projId && e.agyProjectId && fs.existsSync(path.join(PROJ_DIR, `${e.agyProjectId}.json`))) projId = e.agyProjectId;
  if (!projId) projId = findProjectByFolder(root)?.id || null;
  const t = topic ? e.topics[topic] : null;
  const conv = conversation || (t?.agy && !fresh ? t.agy.conversation : null);

  const call = (convId) => {
    const a = ["-p", prompt, "--mode", mode, "--output-format", "json", "--print-timeout", `${timeoutSec}s`];
    if (model) a.push("--model", model);
    a.push(...(projId ? ["--project", projId] : ["--new-project"]));
    if (convId) a.push("-r", convId);
    if (effort) a.push("--effort", effort);
    return runAgy(a, root, timeoutSec);
  };
  let r = call(conv);
  if (conv && r.status !== "SUCCESS" && !conversation) r = call(null); // 오래된 대화면 한 번 새로 시작

  if (!projId) projId = findProjectByFolder(root)?.id || null;
  if (projId) e.agyProjectId = projId;
  if (topic && r.conversation_id) {
    const tt = (e.topics[topic] ??= {});
    tt.agy = { conversation: r.conversation_id, model: model || r.model || null, lastUsed: R.today() };
    if (summary) tt.summary = summary;
  }
  R.save(reg);
  return {
    status: r.status, app, workspace: root, project: e.name, agyProjectId: projId, topic,
    conversation: r.conversation_id ?? null, resumed: !!(conv && r.conversation_id === conv),
    model: model || null, tokens: r.usage?.total_tokens ?? null, seconds: r.duration_seconds != null ? Math.round(r.duration_seconds * 10) / 10 : null,
    response: r.response || r.raw || "",
    ...(r.error ? { error: r.error } : {}),
  };
}
