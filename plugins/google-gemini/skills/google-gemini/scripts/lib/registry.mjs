// 위임 레지스트리: 워크스페이스별 Antigravity 프로젝트 · 주제별 대화 · Gemini 채팅을 기억한다.
// 위치: ~/.claude/delegation/registry.json (GG_REGISTRY 로 바꿀 수 있음). delegate 스킬과 같은 파일 · 형식이다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const REG = process.env.GG_REGISTRY || path.join(os.homedir(), ".claude", "delegation", "registry.json");

export function normKey(p) {
  let s = decodeURIComponent(String(p)).replace(/^file:\/*/, "").replace(/\\/g, "/").replace(/\/+$/, "");
  return s.toLowerCase();
}

export function workspaceRoot(dir = process.cwd()) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return path.resolve(dir);
  }
}

export function load() {
  try {
    const j = JSON.parse(fs.readFileSync(REG, "utf8").replace(/^﻿/, ""));
    j.projects ??= {};
    return j;
  } catch {
    return { projects: {} };
  }
}

export function save(reg) {
  fs.mkdirSync(path.dirname(REG), { recursive: true });
  fs.writeFileSync(REG, JSON.stringify(reg, null, 2), "utf8");
}

export function entry(reg, root) {
  const key = normKey(root);
  reg.projects[key] ??= { name: path.basename(root), topics: {} };
  reg.projects[key].topics ??= {};
  return reg.projects[key];
}

export const today = () => new Date().toISOString().slice(0, 10);
