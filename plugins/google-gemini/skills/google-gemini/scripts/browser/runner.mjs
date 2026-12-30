// ego-browser 런타임에서 한 작업(job)을 실행하고 결과를 JSON 파일로 남긴다.
// 직접 부르지 않는다. scripts/gg.mjs 가 job 파일을 만들고 다음처럼 실행한다.
//   ego-browser nodejs -e "await import('file:///<this file>?job=<job.json>')"
// job: { op, args, space, resultPath }
// 전역 createTaskSpace / useTaskSpace / listTaskSpaces 는 ego-browser 런타임이 제공한다.
const fs = await import("node:fs/promises");
const path = await import("node:path");
const nb = await import("./notebook.mjs");
const gm = await import("./gemini.mjs");

const jobPath = new URL(import.meta.url).searchParams.get("job");
const job = JSON.parse(await fs.readFile(jobPath, "utf8"));
const a = job.args || {};

const slug = (s) => String(s || "untitled").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").replace(/\s+/g, "-").slice(0, 60) || "untitled";

async function openSpace(name) {
  const e = (await listTaskSpaces()).find((s) => s.name === name);
  if (!e) return createTaskSpace(name);
  if (e.ownership === "user") return claimTaskSpace(e.id);
  if (e.ownership === "agentDelegatedToUser") return takeOverTaskSpace(e.id);
  return useTaskSpace(e.id);
}

async function sourceDoc(task, page, s, { live }) {
  if (live && s.type === "google-docs" && s.driveId) {
    try {
      return { markdown: await nb.docsExport(task, s.driveId, "md", page), from: "google-docs-export" };
    } catch (e) {
      const r = await nb.sourceMarkdown(page, s.id);
      return { markdown: r.markdown, from: "notebook", warning: `Docs export 실패: ${e.message}` };
    }
  }
  const r = await nb.sourceMarkdown(page, s.id);
  return { markdown: r.markdown, from: "notebook" };
}

const frontMatter = (s, from) =>
  ["---", `title: ${JSON.stringify(s.title)}`, `source_id: ${s.id}`, `type: ${s.type}`, s.original ? `original: ${s.original}` : null, `extracted_from: ${from}`, "---", ""].filter((x) => x !== null).join("\n");

const ops = {
  async "notebook.list"(t, p) { return nb.list(p); },
  async "notebook.get"(t, p) { return nb.get(p, a.notebook); },
  async "notebook.source"(t, p) {
    const n = await nb.get(p, a.notebook);
    const s = n.sources.find((x) => x.id === a.source || x.title === a.source);
    if (!s) throw new Error(`소스를 찾지 못했습니다: ${a.source}`);
    const d = await sourceDoc(t, p, s, { live: !!a.live });
    return { ...s, extractedFrom: d.from, warning: d.warning, markdown: d.markdown };
  },
  async "notebook.export"(t, p) {
    const n = await nb.get(p, a.notebook);
    await fs.mkdir(a.dir, { recursive: true });
    const files = [];
    let i = 0;
    for (const s of n.sources) {
      i++;
      const d = await sourceDoc(t, p, s, { live: a.live !== false });
      const name = `${String(i).padStart(2, "0")}-${slug(s.title)}.md`;
      await fs.writeFile(path.join(a.dir, name), frontMatter(s, d.from) + d.markdown, "utf8");
      files.push({ file: name, title: s.title, type: s.type, original: s.original, from: d.from, chars: d.markdown.length, warning: d.warning });
    }
    const index = [
      `# ${n.emoji ? n.emoji + " " : ""}${n.title}`,
      "",
      `Gemini Notebook: ${n.url}`,
      `가져온 날: ${new Date().toISOString().slice(0, 10)}`,
      "",
      "| # | 소스 | 종류 | 원본 |",
      "|---|---|---|---|",
      ...files.map((f, k) => `| ${k + 1} | [${f.title.replace(/\|/g, "\\|")}](<${f.file}>) | ${f.type} | ${f.original ? `[열기](${f.original})` : ""} |`),
      "",
    ].join("\n");
    await fs.writeFile(path.join(a.dir, "README.md"), index, "utf8");
    await fs.writeFile(path.join(a.dir, "notebook.json"), JSON.stringify({ ...n, exported: new Date().toISOString(), files }, null, 2), "utf8");
    return { notebook: { id: n.id, title: n.title, url: n.url }, dir: a.dir, files };
  },
  async "notebook.create"(t, p) { return nb.create(p, a.title); },
  async "notebook.addText"(t, p) { return nb.addText(p, a.notebook, a.title, a.content); },
  async "notebook.addUrl"(t, p) { return nb.addUrl(p, a.notebook, a.url); },
  async "notebook.addFile"(t, p) { return nb.addFile(t, p, a.notebook, a.files); },
  async "notebook.ask"(t, p) { return nb.ask(p, a.notebook, a.question, a); },
  async "notebook.history"(t, p) { return nb.history(p, a.notebook); },
  async "studio.list"(t, p) { return nb.studioList(p, a.notebook); },
  async "studio.create"(t, p) { return nb.studioCreate(p, a.notebook, a.kind, a); },
  async "gemini.chats"(t, p) { return gm.chats(p, a); },
  async "gemini.gems"(t, p) { return gm.gems(p); },
  async "gemini.read"(t, p) { return gm.read(p, a.chat, a); },
  async "gemini.send"(t, p) { return gm.send(p, a); },
  async "gemini.images"(t, p) { return gm.images(p, a.chat, a.dir, a); },
};

let result;
if (job.op === "finish") {
  const e = (await listTaskSpaces()).find((s) => s.name === job.space);
  if (e) await (await useTaskSpace(e.id)).finish({ keep: [] });
  result = { ok: true };
} else if (job.op === "cleanup") {
  // 열어 둔 google-gemini 작업 공간(--no-wait 등)을 모두 정리한다. 사용자 공간은 건드리지 않는다.
  const closed = [];
  for (const e of (await listTaskSpaces()).filter((s) => /^google-gemini /.test(s.name || "") && s.ownership !== "user")) {
    const t = e.ownership === "agentDelegatedToUser" ? await takeOverTaskSpace(e.id) : await useTaskSpace(e.id);
    await t.finish({ keep: [] });
    closed.push(e.name);
  }
  result = { ok: true, data: { closed } };
} else {
  const task = await openSpace(job.space);
  const page = (await task.pages())[0] ?? task.page("p1");
  page._task = task; // 보조 탭이 필요한 작업(이미지 받기)용
  try {
    if (!ops[job.op]) throw new Error(`모르는 작업: ${job.op}`);
    result = { ok: true, data: await ops[job.op](task, page) };
    if (result.data?.keepOpen) { result.keepOpen = true; delete result.data.keepOpen; result.data.space = job.space; }
  } catch (e) {
    result = { ok: false, error: e.message, code: e.code || null };
    if (e.code === "SIGN_IN_REQUIRED") { await task.handOff(); result.handedOff = true; }
  }
}
await fs.writeFile(job.resultPath, JSON.stringify(result), "utf8");
console.log(`[google-gemini] ${job.op} ${result.ok ? "ok" : "error"}`);
