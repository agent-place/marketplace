// Gemini 웹 채팅(https://gemini.google.com) 조작. ego-browser 런타임 안에서 실행된다.
// 읽기는 페이지 안 RPC, 보내기는 화면 조작(gemini-image-ego 의 선택자를 그대로 쓴다).
import { rpc, waitReady, assertSignedIn, sleep, ts } from "./rpc.mjs";

const APP = "https://gemini.google.com/app";
const EDITOR = "loc=css:div.ql-editor[contenteditable=true]";
const SEND = "loc=css:button[aria-label='메시지 보내기']";

export const chatId = (x) => String(x).replace(/^https?:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\//, "").replace(/^c_/, "").replace(/[?#].*$/, "");
export const chatUrl = (id) => `${APP}/${chatId(id)}`;

async function ensure(page) {
  const cur = await page.url();
  if (!cur.startsWith("https://gemini.google.com/")) await page.goto(APP, { timeout: 45000 });
  await assertSignedIn(page);
  await waitReady(page);
}

export async function chats(page, { limit = 50 } = {}) {
  await ensure(page);
  const out = [];
  let token = null;
  for (let i = 0; i < 20 && out.length < limit; i++) {
    const r = await rpc(page, "MaZiqc", [Math.min(50, limit - out.length), token, [0, null, 1]]);
    for (const c of r?.[2] || []) {
      out.push({ id: chatId(c[0]), title: c[1], updated: ts(c[5]), url: chatUrl(c[0]) });
    }
    token = r?.[1];
    if (!token || !(r?.[2] || []).length) break;
  }
  return out.slice(0, limit);
}

export async function gems(page) {
  await ensure(page);
  const r = await rpc(page, "CNgdBe", [2, ["ko"], 0]); // 2 = 내가 만든 Gem
  return (r?.[2] || []).map((g) => ({
    id: g[0],
    name: g[1]?.[0] ?? "",
    description: g[1]?.[1] ?? "",
    url: `https://gemini.google.com/gem/${g[0]}`,
    knowledgeFiles: Array.isArray(g[1]?.[12]) ? g[1][12].map((f) => f?.[2]).filter(Boolean) : [],
  }));
}

function parseTurn(t) {
  const user = t?.[2]?.[0]?.[0] ?? "";
  const cand = t?.[3]?.[0]?.[0];
  let n = 0;
  // 답 본문의 생성 이미지 자리표시 URL 은 [이미지 n] 으로 바꾼다.
  const answer = String(cand?.[1]?.[0] ?? "").replace(/https?:\/\/googleusercontent\.com\/image_generation_content\/\S+/g, () => `[이미지 ${++n}]`).trim();
  const time = ts(t?.[4]);
  // 생성 이미지: candidate[12][7] 아래의 lh3 URL (2026-12 관찰). 없으면 candidate[12] 전체에서 찾는다.
  const collect = (root) => {
    const out = [];
    const walk = (x) => {
      if (typeof x === "string" && /^https:\/\/lh3\.googleusercontent\.com\//.test(x)) out.push(x);
      else if (Array.isArray(x)) x.forEach(walk);
    };
    walk(root);
    return [...new Set(out)];
  };
  let imageUrls = collect(cand?.[12]?.[7]);
  if (!imageUrls.length) imageUrls = collect(cand?.[12]);
  return { responseId: t?.[0]?.[1] ?? null, time, user, answer, imageCount: imageUrls.length, imageUrls };
}

export async function read(page, id, { limit = 50 } = {}) {
  await ensure(page);
  const r = await rpc(page, "hNvQHb", [`c_${chatId(id)}`, limit, null, 1, [1], [4], null, 1]);
  const turns = (r?.[0] || []).map(parseTurn);
  // 응답은 최신 순이다. 시간 순으로 돌린다.
  turns.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  return { id: chatId(id), url: chatUrl(id), turns };
}

// 메시지를 보내고 답을 받는다. target: "new" | 채팅 ID/URL | {gem: id}
export async function send(page, { chat = "new", gem = null, prompt, uploads = [], timeoutSec = 600, wantImage = false, imageOut = null, noWait = false, model: modelName = null }) {
  const target = gem ? `https://gemini.google.com/gem/${gem}`
    : chat === "new" ? APP
    : /^https:\/\/gemini\.google\.com\//.test(chat) && !/\/app\//.test(chat) ? chat // 노트북 · Gem 홈 URL
    : chatUrl(chat);
  // 작업 탭은 보이지만 포커스가 없어 Gemini 가 답을 받지 않는다. 사용자의 창 포커스를 뺏지 않고 포커스를 흉내 낸다.
  await page.cdp("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  await page.goto(target, { timeout: 45000 });
  await assertSignedIn(page);
  await page.waitForSelector(EDITOR, { timeout: 30000 });
  // 모델 고르기: --model 로 준 이름(화면의 모델 선택 메뉴 글자). 이미지는 '자동 모드' 에서만 된다(Neon 은 거절).
  const want = modelName || (wantImage ? "자동 모드" : null);
  let model = await page.evaluate(() => (document.querySelector("button[aria-label^='모드 선택 도구']")?.innerText || "").trim().split("\n")[0]);
  if (want && !model.includes(want)) {
    await page.click("loc=css:button[aria-label^='모드 선택 도구']", { label: "open model menu" });
    await sleep(1200);
    const label = () => page.evaluate(() => (document.querySelector("button[aria-label^='모드 선택 도구']")?.innerText || "").trim().split("\n")[0]);
    await page.click(`loc=css:[role=menu] [role=menuitem]:has-text("${want}")`, { label: "select model" }).catch(() => {});
    await sleep(1200);
    if (!(await label()).includes(want)) { await page.click(`text=${want}`, { label: "select model" }).catch(() => {}); await sleep(1200); }
    const now = await label();
    if (!now.includes(want)) { await page.keyboard.press("Escape").catch(() => {}); throw new Error(`모델 '${want}' 을 고르지 못했습니다(지금: ${now})`); }
    model = model ? `${now} (바꿈: ${model})` : now;
  }
  for (const file of uploads) {
    await page.click("loc=css:button[aria-label='업로드 및 도구']", { label: "open upload menu" });
    await sleep(1000);
    const chooserP = page.waitForFileChooser({ timeout: 10000 });
    await page.click("loc=role:menuitem[name*='파일 업로드']", { label: "choose file upload" });
    await (await chooserP).setFiles([file]);
    await sleep(4000);
  }
  await page.click(EDITOR, { label: "focus prompt box" });
  // 클립보드 붙여넣기는 창이 앞에 있어야 해서 쓰지 않는다. insertText 는 배경 탭에서도 된다.
  await page.keyboard.insertText(prompt);
  await sleep(800);
  const typed = await page.evaluate(() => document.querySelector("div.ql-editor")?.innerText.trim().length || 0);
  if (!typed) throw new Error("입력창에 글이 들어가지 않았습니다");
  // 보내기 전 상태: 기존 채팅이면 마지막 응답 ID, 새 채팅이면 최근 채팅 ID 들.
  const isChat = /^[0-9a-f]{8,}$/.test(chatId(chat || "")) && !gem && chat !== "new";
  let id = isChat ? chatId(chat) : null;
  const lastBefore = id ? (await read(page, id, { limit: 1 }).catch(() => null))?.turns?.slice(-1)[0]?.responseId ?? null : null;
  const known = id ? null : new Set((await chats(page, { limit: 10 }).catch(() => [])).map((c) => c.id));
  const hasSend = await page.waitForSelector(SEND, { timeout: 10000 }).then(() => true, () => false);
  if (!hasSend) throw new Error("보내기 버튼이 없습니다(이전 답이 생성 중일 수 있음). 잠시 뒤 다시 하거나 채팅을 열어 확인하세요.");
  // 보낸 것이 확인될 때까지(입력창이 비거나 질문 수가 늘어남) 기다리고, 안 되면 한 번 더 누르고 Enter 도 시도한다.
  const sentCheck = () => page.evaluate((n) => (document.querySelector("div.ql-editor")?.innerText.trim().length || 0) === 0 || document.querySelectorAll("user-query").length > n, uqBefore);
  const uqBefore = await page.evaluate(() => document.querySelectorAll("user-query").length);
  let sent = false;
  for (const how of ["click", "click", "enter"]) {
    if (how === "click") await page.click(SEND, { label: "send prompt" }).catch(() => {});
    else await page.press(EDITOR, "Enter").catch(() => {});
    for (let i = 0; i < 8 && !sent; i++) { await sleep(1000); sent = await sentCheck(); }
    if (sent) break;
  }
  if (!sent) throw new Error("메시지가 보내지지 않았습니다(입력창에 글이 남아 있음)");
  const sentAt = Date.now();
  if (noWait) {
    for (let i = 0; i < 30 && !id; i++) {
      await sleep(3000);
      const u = await page.url();
      if (/\/app\/[0-9a-f]+/.test(u)) id = chatId(u);
      else if (known) id = (await chats(page, { limit: 10 }).catch(() => [])).find((c) => !known.has(c.id))?.id ?? null;
    }
    // 탭을 닫으면 답 생성이 끊긴다. 작업 공간을 열어 둔다(나중에 gg cleanup 으로 닫음).
    return { id, url: id ? chatUrl(id) : null, sent: true, finished: false, keepOpen: true, model, note: `보냈습니다. 답은 gemini read ${id ?? "<채팅>"} 로 확인하고, 다 받은 뒤 gg cleanup 으로 작업 탭을 닫으세요.` };
  }

  // 답은 화면이 아니라 대화 RPC 로 기다린다(배경 탭 · 오래 생각하는 모델에서도 된다).
  let last = null, prev = null, stable = 0;
  while (Date.now() - sentAt < timeoutSec * 1000) {
    await sleep(4000);
    if (!id) {
      const u = await page.url();
      if (/\/app\/[0-9a-f]+/.test(u)) id = chatId(u);
      else {
        const fresh = (await chats(page, { limit: 10 }).catch(() => [])).find((c) => !known.has(c.id));
        if (fresh) id = fresh.id;
      }
      if (!id) continue;
    }
    const conv = await read(page, id, { limit: 1 }).catch(() => null);
    last = conv?.turns?.slice(-1)[0] ?? null;
    if (!last || last.responseId === lastBefore || !last.answer) { stable = 0; continue; }
    const sig = last.answer.length + ":" + last.imageCount;
    if (sig === prev && (!wantImage || last.imageCount > 0 || Date.now() - sentAt > 120000)) { if (++stable >= 1) break; } else stable = 0;
    prev = sig;
  }
  const done = !!(last && last.answer && last.responseId !== lastBefore && stable >= 1);
  const result = { id, url: id ? chatUrl(id) : null, answer: last?.answer ?? "", images: last?.imageCount ?? 0, finished: done, model };
  if (!done) {
    result.keepOpen = true; // 닫으면 생성이 끊긴다
    result.note = `제한 시간(${timeoutSec}초) 안에 답이 끝나지 않았습니다. 작업 탭은 열어 둡니다. 나중에 gemini read ${id ?? "<채팅>"} 로 확인하고 gg cleanup 으로 닫으세요.`;
  }
  if (imageOut) {
    if (last?.imageUrls?.length) result.image = await saveImage(page, last.imageUrls[last.imageUrls.length - 1], imageOut);
    else result.imageError = "답에 이미지가 없습니다(거절 · 할당량 · 글 답일 수 있음). answer 를 확인하세요.";
  }
  return result;
}

// 생성 이미지 URL(lh3.googleusercontent.com) 을 로그인 세션으로 원본 크기로 받는다.
async function saveImage(page, url, file) {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  await fs.mkdir(path.dirname(file), { recursive: true });
  const full = /=[a-z0-9-]+$/i.test(url) ? url.replace(/=[a-z0-9-]+$/i, "=s0") : url + "=s0";
  // 1) 서명된 URL 은 보통 쿠키 없이 받힌다(Node fetch).
  for (const u of [full, url]) {
    try {
      const r = await fetch(u);
      if (r.ok && /^image\//.test(r.headers.get("content-type") || "")) {
        const buf = Buffer.from(await r.arrayBuffer());
        await fs.writeFile(file, buf);
        return { file, bytes: buf.length, type: r.headers.get("content-type") };
      }
    } catch {}
  }
  // 2) 안 되면(로그인 리디렉트) 임시 탭에서 이미지를 열고 같은 출처 캔버스로 PNG 를 뽑는다.
  const task = page._task;
  const p = task ? await task.newPage() : page;
  try {
    for (const u of [full, url]) {
      try {
        await p.goto(u, { timeout: 45000 });
        const d = await p.evaluate(() => {
          const img = document.querySelector("img");
          if (!img || !img.naturalWidth) return null;
          const c = document.createElement("canvas");
          c.width = img.naturalWidth; c.height = img.naturalHeight;
          c.getContext("2d").drawImage(img, 0, 0);
          return { dataUrl: c.toDataURL("image/png"), w: img.naturalWidth, h: img.naturalHeight };
        });
        if (!d) continue;
        const buf = Buffer.from(d.dataUrl.split(",")[1], "base64");
        await fs.writeFile(file, buf);
        return { file, bytes: buf.length, width: d.w, height: d.h };
      } catch {}
    }
  } finally {
    if (p !== page) await p.close().catch(() => {});
  }
  throw new Error("생성 이미지를 내려받지 못했습니다");
}

// 채팅의 생성 이미지를 원본 크기로 내려받는다. --last N 이면 마지막 N 개 답만.
export async function images(page, id, outDir, { last = 0 } = {}) {
  const conv = await read(page, id, { limit: 100 });
  const turns = last ? conv.turns.slice(-last) : conv.turns;
  const saved = [];
  let k = 0;
  for (const [ti, t] of turns.entries()) {
    for (const [ii, url] of (t.imageUrls || []).entries()) {
      k++;
      const file = `${outDir.replace(/[\\/]+$/, "")}/${conv.id}-${String(ti + 1).padStart(2, "0")}-${ii + 1}.png`;
      saved.push({ turn: t.responseId, ...(await saveImage(page, url, file)) });
    }
  }
  return { id: conv.id, count: k, saved };
}
