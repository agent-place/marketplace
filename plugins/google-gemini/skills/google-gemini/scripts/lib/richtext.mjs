// Gemini Notebook(NotebookLM) 소스 원문(hizoJc 응답의 구조화 텍스트)을 마크다운으로 바꾼다.
// 블록 형식 (2026-12 관찰):
//   문단: [start, end, [runs, [null, style], null, bullet?]]
//   표:   [start, end, null, null, [rows, cols, [[s, e, [[s, e, [blocks...]] ...]] ...]]]
//   run:  [start, end, [text, styleArray?]]  styleArray[0]=true 굵게, [4]=[글꼴] 또는 [7]=true 고정폭
// style: 1 본문, 2 제목, 3 부제, 4~9 제목1~6 (Google Docs 문단 스타일 순서)

const HEADING = { 2: "# ", 3: "## ", 4: "## ", 5: "### ", 6: "#### ", 7: "##### ", 8: "###### ", 9: "###### " };

function runText(run) {
  const body = Array.isArray(run) ? run[2] : null;
  if (!Array.isArray(body) || typeof body[0] !== "string") return "";
  let t = body[0];
  const st = Array.isArray(body[1]) ? body[1] : [];
  const core = t.replace(/\n+$/, "");
  const tail = t.slice(core.length);
  if (!core.trim()) return t;
  let s = core;
  const mono = st[7] === true || (Array.isArray(st[4]) && /mono|courier|consol/i.test(String(st[4][0])));
  if (mono) s = "`" + s + "`";
  else if (st[0] === true) {
    const lead = s.match(/^\s*/)[0];
    const trail = s.match(/\s*$/)[0];
    s = lead + "**" + s.trim() + "**" + trail;
  }
  const link = st.find((x) => typeof x === "string" && /^https?:\/\//.test(x)) ||
    (Array.isArray(st[2]) && typeof st[2][0] === "string" && /^https?:\/\//.test(st[2][0]) ? st[2][0] : null);
  if (link) s = `[${s}](${link})`;
  return s + tail;
}

function deepStrings(x, out = []) {
  if (typeof x === "string") out.push(x);
  else if (Array.isArray(x)) for (const y of x) deepStrings(y, out);
  return out;
}

function tableMd(t) {
  const rows = Array.isArray(t[2]) ? t[2] : [];
  const cells = rows.map((row) =>
    (Array.isArray(row[2]) ? row[2] : []).map((cell) =>
      blocksMd(Array.isArray(cell[2]) ? cell[2] : [])
        .replace(/\n+/g, "<br>")
        .replace(/\|/g, "\\|")
        .trim(),
    ),
  );
  if (!cells.length) return "";
  if (cells.length === 1 && cells[0].length === 1) return cells[0][0]; // 1x1 표는 상자 글로 본다
  const cols = Math.max(...cells.map((r) => r.length));
  const line = (r) => "| " + Array.from({ length: cols }, (_, i) => r[i] ?? "").join(" | ") + " |";
  return [line(cells[0]), "|" + " --- |".repeat(cols), ...cells.slice(1).map(line)].join("\n");
}

function blockMd(b) {
  if (!Array.isArray(b)) return { text: "", list: false };
  if (b[2] == null && Array.isArray(b[4])) return { text: tableMd(b[4]), list: false };
  const x = b[2];
  if (!Array.isArray(x)) return { text: deepStrings(b.slice(2)).join(""), list: false };
  const runs = Array.isArray(x[0]) ? x[0] : [];
  let text = runs.map(runText).join("").replace(/\n+$/, "").replace(/\u000b/g, "\n");
  const style = Array.isArray(x[1]) ? x[1][1] : 1;
  const bullet = Array.isArray(x[3]) ? x[3] : null;
  if (bullet) {
    const level = Number(bullet[2]) || 0;
    const glyph = bullet[4] && typeof bullet[4] === "object" ? String(bullet[4]["101"] ?? "") : "";
    const mark = /\d/.test(glyph) ? "1. " : "- ";
    return { text: "  ".repeat(level) + mark + text, list: true };
  }
  if (HEADING[style] && text.trim()) text = HEADING[style] + text.replace(/\*\*/g, "");
  return { text, list: false };
}

export function blocksMd(blocks) {
  const out = [];
  let prevList = false;
  for (const b of blocks || []) {
    const { text, list } = blockMd(b);
    if (!text.trim()) continue;
    if (out.length) out.push(list && prevList ? "\n" : "\n\n");
    out.push(text);
    prevList = list;
  }
  return out.join("");
}

const isBlock = (b) => Array.isArray(b) && typeof b[0] === "number" && typeof b[1] === "number";

// hizoJc 응답(data) 에서 마크다운 본문을 만든다. data[0]=소스 머리, data[3]=[[블록...]] (감싼 깊이는 바뀔 수 있어 찾아 내려간다)
export function sourceToMarkdown(data) {
  let x = data?.[3];
  for (let i = 0; i < 6 && Array.isArray(x) && !isBlock(x[0]); i++) x = x[0];
  if (Array.isArray(x) && isBlock(x[0])) return blocksMd(x).trim() + "\n";
  return deepStrings(data?.[3] ?? []).join("").trim() + "\n";
}
