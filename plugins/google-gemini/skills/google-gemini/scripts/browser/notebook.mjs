// Gemini Notebook(NotebookLM, https://notebook.google.com) 조작. ego-browser 런타임 안에서 실행된다.
import { rpc, waitReady, assertSignedIn, sleep, ts } from "./rpc.mjs";
import { sourceToMarkdown } from "../lib/richtext.mjs";

const HOME = "https://notebook.google.com/";
export const nbUrl = (id) => `${HOME}notebook/${id}`;

// 소스 종류 코드 (관찰 + 추정). 모르는 값은 type-<n> 으로 둔다.
const TYPES = { 1: "google-docs", 2: "google-slides", 3: "pdf", 4: "text", 5: "web", 8: "markdown", 9: "youtube", 10: "audio", 11: "docx", 13: "image", 14: "google-sheets", 18: "gemini-chat" };

function firstUrl(x) {
  if (typeof x === "string") return /^https?:\/\//.test(x) ? x : null;
  if (Array.isArray(x)) for (const y of x) { const u = firstUrl(y); if (u) return u; }
  return null;
}

export function parseSource(s) {
  const m = Array.isArray(s?.[2]) ? s[2] : [];
  const code = m[4];
  const type = TYPES[code] || (code != null ? `type-${code}` : "unknown");
  const driveId = Array.isArray(m[0]) && typeof m[0][0] === "string" ? m[0][0] : null;
  const chatRef = (Array.isArray(m[13]) ? m[13] : []).find((v) => typeof v === "string" && v.startsWith("c_")) || null;
  let original = null;
  if (driveId) {
    const kind = type === "google-slides" ? "presentation" : type === "google-sheets" ? "spreadsheets" : type === "google-docs" ? "document" : null;
    original = kind ? `https://docs.google.com/${kind}/d/${driveId}/edit` : `https://drive.google.com/open?id=${driveId}`;
  } else if (chatRef) original = `https://gemini.google.com/app/${chatRef.slice(2)}`;
  else original = firstUrl(m.slice(5));
  return {
    id: s?.[0]?.[0] ?? null,
    title: s?.[1] ?? "",
    type,
    words: typeof m[1] === "number" ? m[1] : null,
    created: ts(m[2]),
    driveId,
    geminiChatId: chatRef,
    original,
    status: Array.isArray(s?.[3]) ? s[3][1] : null,
  };
}

function parseNotebook(nb) {
  const meta = Array.isArray(nb?.[5]) ? nb[5] : [];
  return {
    id: nb?.[2],
    title: nb?.[0] ?? "",
    emoji: nb?.[3] ?? null,
    url: nbUrl(nb?.[2]),
    sourceCount: Array.isArray(nb?.[1]) ? nb[1].length : 0,
    updated: ts(meta[5]),
    created: ts(meta[8]),
  };
}

async function open(page, path = "") {
  const want = HOME + path;
  const cur = await page.url();
  if (!cur.startsWith(want) || path === "") {
    if (cur !== want) await page.goto(want, { timeout: 45000 });
  }
  await assertSignedIn(page);
  await waitReady(page);
}

export async function list(page) {
  await open(page);
  const r = await rpc(page, "wXbhsf", [null, 1, null, [2]]);
  return (r?.[0] || []).map(parseNotebook);
}

export async function get(page, id) {
  await open(page, `notebook/${id}`);
  const r = await rpc(page, "rLM1Ne", [id, null, [2], null, 0]);
  const nb = r?.[0];
  if (!nb) throw new Error(`노트북을 찾지 못했습니다: ${id}`);
  return { ...parseNotebook(nb), sources: (nb[1] || []).map(parseSource) };
}

export async function sourceMarkdown(page, sourceId) {
  const r = await rpc(page, "hizoJc", [[sourceId], [2], [2]]);
  return { meta: parseSource(r?.[0]), markdown: sourceToMarkdown(r) };
}

// 원본 Google Docs 를 export(md · txt · html)로 받는다. 로그인 세션을 쓰는 ego 의 page.fetch 로 받는다.
// 지금 페이지에서 안 되면 docs.google.com 탭을 잠깐 열어 다시 받는다.
export async function docsExport(task, driveId, format = "md", page = null) {
  const url = `https://docs.google.com/document/d/${driveId}/export?format=${format}`;
  const get = async (p) => {
    const r = await p.fetch(url, { timeout: 60000 });
    if (r.status !== 200) throw new Error(`Docs export HTTP ${r.status}`);
    if (/text\/html/.test(r.headers?.["content-type"] || "") && format !== "html" && /accounts\.google\.com|ServiceLogin/.test(r.body)) throw new Error("Docs 로그인 필요");
    return String(r.body);
  };
  if (page) { try { return await get(page); } catch {} }
  const p = await task.newPage();
  try {
    await p.goto("https://docs.google.com/document/u/0/", { timeout: 45000 });
    await assertSignedIn(p);
    return await get(p);
  } finally {
    await p.close().catch(() => {});
  }
}

// ---------- 쓰기 ----------

export async function create(page, title) {
  await open(page);
  const r = await rpc(page, "CCqFvf", [title, null, null, [2], [1]]);
  const id = r?.[2];
  if (!id) throw new Error("노트북 만들기 응답에 ID 가 없습니다");
  return { id, title, url: nbUrl(id) };
}

export async function addText(page, nbId, title, content) {
  await open(page, `notebook/${nbId}`);
  const r = await rpc(page, "izAoDd", [[[null, [title, content], null, null, null, null, null, null]], nbId, [2], null, null]);
  return (r?.[0] || []).map(parseSource);
}

export async function addUrl(page, nbId, url) {
  await open(page, `notebook/${nbId}`);
  const yt = /youtube\.com|youtu\.be/.test(url);
  const args = yt
    ? [[[null, null, null, null, null, null, null, [url], null, null, 1]], nbId, [2], [1, null, null, null, null, null, null, null, null, null, [1]]]
    : [[[null, null, [url], null, null, null, null, null]], nbId, [2], null, null];
  const r = await rpc(page, "izAoDd", args);
  return (r?.[0] || []).map(parseSource);
}

// 파일 업로드는 화면 조작으로 한다.
export async function addFile(task, page, nbId, files) {
  await open(page, `notebook/${nbId}`);
  const before = (await get(page, nbId)).sources.map((s) => s.id);
  await page.click("loc=css:button[aria-label='출처 추가']", { label: "open add source" });
  const UPLOAD = 'loc=css:[role=dialog] button:has-text("파일 업로드")';
  await page.waitForSelector(UPLOAD, { timeout: 15000 });
  const chooserP = page.waitForFileChooser({ timeout: 15000 });
  await page.click(UPLOAD, { label: "choose file upload" }); // 파일 선택 창은 실제 클릭으로만 열린다
  await (await chooserP).setFiles(files);
  for (let i = 0; i < 60; i++) {
    await sleep(2000);
    const now = await get(page, nbId);
    const added = now.sources.filter((s) => !before.includes(s.id));
    if (added.length >= files.length) return added;
  }
  throw new Error("업로드한 파일이 소스 목록에 나타나지 않았습니다(120초)");
}

// 노트북에 질문하고 답을 받는다(화면 조작).
// 노트북 채팅 기록: hPTbtc 로 대화 ID, khqZz 로 차례(답 본문은 마크다운, [n] 은 소스 인용)
async function chatTurns(page, nbId) {
  const h = await rpc(page, "hPTbtc", [[], null, nbId, 20]);
  const conv = h?.[0]?.[0]?.[0] ?? null;
  if (!conv) return { conv: null, turns: [] };
  const r = await rpc(page, "khqZz", [[], null, null, conv, 50]);
  const turns = (r?.[0] || []).map((t) => ({ id: t?.[0], time: ts(t?.[1]), role: t?.[2], text: typeof t?.[4]?.[0]?.[0] === "string" ? t[4][0][0] : typeof t?.[3] === "string" ? t[3] : null }));
  return { conv, turns };
}

export async function history(page, nbId) {
  await open(page, `notebook/${nbId}`);
  return { notebook: nbId, ...(await chatTurns(page, nbId)) };
}

// 노트북에 질문하고 답을 받는다. 입력 · 제출은 화면 조작, 답은 RPC 로 기다린다.
export async function ask(page, nbId, question, { timeoutSec = 180 } = {}) {
  await page.cdp("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  await open(page, `notebook/${nbId}`);
  const box = "loc=css:textarea[aria-label='쿼리 상자']";
  const submit = "loc=css:query-box button[aria-label='제출']";
  await page.waitForSelector(box, { timeout: 30000 });
  const seen = new Set((await chatTurns(page, nbId)).turns.map((t) => t.id));
  await page.click(box, { label: "focus query box" });
  await page.keyboard.insertText(question);
  await sleep(600);
  await page.click(submit, { label: "submit question" });
  const t0 = Date.now();
  let ans = null, prev = null;
  while (Date.now() - t0 < timeoutSec * 1000) {
    await sleep(3000);
    const { turns } = await chatTurns(page, nbId).catch(() => ({ turns: [] }));
    const fresh = turns.filter((t) => !seen.has(t.id) && t.text && t.text !== question);
    ans = fresh[fresh.length - 1] ?? null;
    if (ans && ans.text === prev) break;
    prev = ans?.text ?? null;
  }
  return { notebook: nbId, question, answer: ans?.text ?? "", finished: !!ans && ans.text === prev, note: ans ? undefined : "제한 시간 안에 답을 받지 못했습니다. notebook history 로 확인하세요." };
}

// ---------- 스튜디오 ----------

// 스튜디오 결과물: gArtLc 의 artifact = [id, title, typeCode, sourceRefs, status(2 생성 중, 3 완료), …, created(10)]
// 보고서처럼 글로 된 결과물은 본문(200자 넘는 문자열)을 content 로 돌려준다. 마인드맵 · 오디오 · 동영상 본문은 아직 못 읽는다.
const STATUS = { 1: "queued", 2: "generating", 3: "done", 4: "failed" };
function parseArtifact(a) {
  const texts = [];
  const walk = (y) => { if (typeof y === "string" && y.length > 200) texts.push(y); else if (Array.isArray(y)) y.forEach(walk); };
  walk(a?.slice?.(5));
  return { id: a?.[0], title: a?.[1], typeCode: a?.[2], status: STATUS[a?.[4]] || a?.[4], created: ts(a?.[10]), content: texts.sort((x, y) => y.length - x.length)[0] || null };
}

export async function studioList(page, nbId) {
  await open(page, `notebook/${nbId}`);
  const arts = await rpc(page, "gArtLc", [[2], nbId, 'NOT artifact.status = "ARTIFACT_STATUS_SUGGESTED"']);
  return { notebook: nbId, artifacts: (arts?.[0] || []).map(parseArtifact) };
}

const STUDIO_LABEL = { mindmap: "마인드맵", report: "보고서", slides: "슬라이드 자료", video: "동영상 개요", audio: "AI 오디오 오버뷰", flashcards: "플래시카드", quiz: "퀴즈", infographic: "인포그래픽", comic: "만화" };

// 스튜디오 버튼 → 옵션 창(언어 · 소스 · 주제) → '지금 생성'. 완료(status done)까지 RPC 로 기다린다.
export async function studioCreate(page, nbId, kind, { timeoutSec = 300, prompt = null } = {}) {
  const label = STUDIO_LABEL[kind] || kind;
  await page.cdp("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  const before = new Set((await studioList(page, nbId)).artifacts.map((x) => x.id));
  await page.click(`loc=role:button[name='${label}']`, { label: `open ${kind} options` });
  const GO = 'loc=css:[role=dialog] button:has-text("지금 생성")';
  const hasDialog = await page.waitForSelector(GO, { timeout: 15000 }).then(() => true, () => false);
  if (hasDialog) {
    if (prompt) {
      await page.click("loc=css:[role=dialog] textarea", { label: "focus topic box" });
      await page.keyboard.insertText(prompt);
    }
    await page.click(GO, { label: "generate now" });
  }
  const t0 = Date.now();
  let item = null;
  while (Date.now() - t0 < timeoutSec * 1000) {
    await sleep(5000);
    item = (await studioList(page, nbId)).artifacts.find((x) => !before.has(x.id)) || null;
    if (item && (item.status === "done" || item.status === "failed")) break;
  }
  return { notebook: nbId, kind, created: item, note: item?.status === "done" ? undefined : "아직 완료되지 않았습니다. 잠시 뒤 studio list 로 확인하세요." };
}
