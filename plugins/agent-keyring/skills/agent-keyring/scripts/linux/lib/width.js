'use strict';
// 터미널 칸 폭 계산. 한글 · 한자 · 가나 · 전각 문자 · 대부분의 그림 문자는 2칸, 결합 문자는 0칸.
// 글자 단위는 자소가 아니라 사용자가 보는 글자(grapheme)다. Intl.Segmenter 가 없으면 코드 포인트 단위로 나눈다.
// 폭이 애매한(East Asian Ambiguous) 문자(· ─ 등)는 터미널 설정에 따라 1칸 또는 2칸으로 그려지므로
// 시작할 때 실제 폭을 재서(setAmbiguousWide) 맞춘다. 화면 틀(제목 줄 · 안내)에는 애매한 문자를 쓰지 않는다

const WIDE = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
  [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
  [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
  [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e],
  [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x16fe0, 0x16fe4],
  [0x17000, 0x18cff], [0x1b000, 0x1b2ff], [0x1f004, 0x1f004], [0x1f0cf, 0x1f0cf], [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a], [0x1f200, 0x1f251], [0x1f300, 0x1f320], [0x1f32d, 0x1f335], [0x1f337, 0x1f37c],
  [0x1f37e, 0x1f393], [0x1f3a0, 0x1f3ca], [0x1f3cf, 0x1f3d3], [0x1f3e0, 0x1f3f0], [0x1f3f4, 0x1f3f4],
  [0x1f3f8, 0x1f43e], [0x1f440, 0x1f440], [0x1f442, 0x1f4fc], [0x1f4ff, 0x1f53d], [0x1f54b, 0x1f54e],
  [0x1f550, 0x1f567], [0x1f57a, 0x1f57a], [0x1f595, 0x1f596], [0x1f5a4, 0x1f5a4], [0x1f5fb, 0x1f64f],
  [0x1f680, 0x1f6c5], [0x1f6cc, 0x1f6cc], [0x1f6d0, 0x1f6d2], [0x1f6d5, 0x1f6d7], [0x1f6eb, 0x1f6ec],
  [0x1f6f4, 0x1f6fc], [0x1f7e0, 0x1f7eb], [0x1f90c, 0x1f93a], [0x1f93c, 0x1f945], [0x1f947, 0x1f9ff],
  [0x1fa70, 0x1faff], [0x20000, 0x2fffd], [0x30000, 0x3fffd],
];

// 자주 나오는 애매한 폭 문자: · (U+00B7) ‧ – — ‘ ’ “ ” … ※ 상자 그리기 · 도형 · 원 숫자 등
const AMBIGUOUS = [
  [0x00a1, 0x00a1], [0x00a4, 0x00a4], [0x00a7, 0x00a8], [0x00aa, 0x00aa], [0x00ad, 0x00ae], [0x00b0, 0x00b4],
  [0x00b6, 0x00ba], [0x00bc, 0x00bf], [0x00c6, 0x00c6], [0x00d0, 0x00d0], [0x00d7, 0x00d8], [0x00de, 0x00e1],
  [0x00e6, 0x00e6], [0x00e8, 0x00ea], [0x00ec, 0x00ed], [0x00f0, 0x00f0], [0x00f2, 0x00f3], [0x00f7, 0x00fa],
  [0x00fc, 0x00fc], [0x00fe, 0x00fe], [0x2010, 0x2010], [0x2013, 0x2016], [0x2018, 0x2019], [0x201c, 0x201d],
  [0x2020, 0x2022], [0x2024, 0x2027], [0x2030, 0x2030], [0x2032, 0x2033], [0x2035, 0x2035], [0x203b, 0x203b],
  [0x203e, 0x203e], [0x2103, 0x2103], [0x2116, 0x2116], [0x2121, 0x2122], [0x2160, 0x216b], [0x2170, 0x2179],
  [0x2190, 0x2199], [0x21d2, 0x21d2], [0x21d4, 0x21d4], [0x2200, 0x2200], [0x2202, 0x2203], [0x2207, 0x2208],
  [0x220b, 0x220b], [0x220f, 0x220f], [0x2211, 0x2211], [0x221a, 0x221a], [0x221d, 0x2220], [0x2227, 0x222c],
  [0x2234, 0x2237], [0x2260, 0x2261], [0x2264, 0x2265], [0x2282, 0x2283], [0x2312, 0x2312], [0x2460, 0x24e9],
  [0x24eb, 0x254b], [0x2550, 0x2573], [0x2580, 0x258f], [0x2592, 0x2595], [0x25a0, 0x25a1], [0x25a3, 0x25a9],
  [0x25b2, 0x25b3], [0x25b6, 0x25b7], [0x25bc, 0x25bd], [0x25c0, 0x25c1], [0x25c6, 0x25c8], [0x25cb, 0x25cb],
  [0x25ce, 0x25d1], [0x25e2, 0x25e5], [0x25ef, 0x25ef], [0x2605, 0x2606], [0x2609, 0x2609], [0x260e, 0x260f],
  [0x261c, 0x261c], [0x261e, 0x261e], [0x2640, 0x2640], [0x2642, 0x2642], [0x2660, 0x2661], [0x2663, 0x2665],
  [0x2667, 0x266a], [0x266c, 0x266d], [0x266f, 0x266f], [0x273d, 0x273d], [0x2776, 0x277f], [0x3248, 0x324f],
];

let ambiguousWide = false;

/** 애매한 폭 문자를 2칸으로 볼지 정한다(터미널에서 잰 값) */
function setAmbiguousWide(on) {
  ambiguousWide = !!on;
}

function inRanges(cp, ranges) {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp < ranges[mid][0]) {
      hi = mid - 1;
    } else if (cp > ranges[mid][1]) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

const MARK = /^[\p{Mn}\p{Me}]$/u;
// 폭 없는 서식 문자: ZWSP · ZWJ · 방향 표시 · 단어 결합 · 이체자 선택자 · BOM
const ZERO_RANGES = [[0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x2064], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xe0100, 0xe01ef]];

/** 코드 포인트 하나의 칸 폭. 제어 문자는 0 */
function cpWidth(cp) {
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) {
    return 0;
  }
  if (cp < 0x7f) {
    return 1;
  }
  // 한글 중성 · 종성 자모(조합형)는 앞 초성에 붙어 0칸
  if ((cp >= 0x1160 && cp <= 0x11ff) || (cp >= 0xd7b0 && cp <= 0xd7ff)) {
    return 0;
  }
  if (inRanges(cp, ZERO_RANGES) || MARK.test(String.fromCodePoint(cp))) {
    return 0;
  }
  if (inRanges(cp, WIDE)) {
    return 2;
  }
  if (ambiguousWide && inRanges(cp, AMBIGUOUS)) {
    return 2;
  }
  return 1;
}

/** 글자(grapheme) 하나의 칸 폭. 결합 문자만 있으면 0, 넓은 코드 포인트가 하나라도 있으면 2 */
function graphemeWidth(g) {
  let w = 0;
  for (const ch of g) {
    const cw = cpWidth(ch.codePointAt(0));
    if (cw > w) {
      w = cw;
    }
  }
  return w;
}

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/** 문자열을 글자 목록으로. 조합형 한글(자모 나열)은 완성형으로 합친 뒤 나눈다 */
function graphemes(text) {
  const s = String(text || '').normalize('NFC');
  if (segmenter) {
    return Array.from(segmenter.segment(s), (x) => x.segment);
  }
  // Segmenter 가 없으면 결합 문자를 앞 글자에 붙임
  const out = [];
  for (const ch of s) {
    if (out.length && cpWidth(ch.codePointAt(0)) === 0 && !/[\x00-\x1f\x7f]/.test(ch)) {
      out[out.length - 1] += ch;
    } else {
      out.push(ch);
    }
  }
  return out;
}

/** 문자열의 칸 폭 */
function textWidth(text) {
  let w = 0;
  for (const g of graphemes(text)) {
    w += graphemeWidth(g);
  }
  return w;
}

/** 칸 폭 limit 안에 들어가게 자른 문자열(넘치면 마지막 칸에 ellipsis) */
function fit(text, limit, ellipsis = '~') {
  if (limit <= 0) {
    return '';
  }
  const gs = graphemes(text);
  let w = 0;
  let out = '';
  for (let i = 0; i < gs.length; i++) {
    const gw = graphemeWidth(gs[i]);
    if (w + gw > limit) {
      // 마지막 칸에 줄임 표시. 넓은 글자가 걸리면 그 자리를 비움
      while (out && w + textWidth(ellipsis) > limit) {
        const last = graphemes(out).pop();
        out = out.slice(0, out.length - last.length);
        w -= graphemeWidth(last);
      }
      return out + ellipsis;
    }
    out += gs[i];
    w += gw;
  }
  return out;
}

/** 칸 폭 width 로 줄바꿈한 줄 목록. 띄어쓰기에서 먼저 나누고, 긴 단어는 글자 단위로 나눈다 */
function wrap(text, width) {
  const lines = [];
  String(text || '').split('\n').forEach((para) => {
    let line = '';
    let lw = 0;
    para.split(/(\s+)/).forEach((word) => {
      if (!word) {
        return;
      }
      const ww = textWidth(word);
      if (lw + ww <= width) {
        line += word;
        lw += ww;
        return;
      }
      if (/^\s+$/.test(word)) {
        lines.push(line);
        line = '';
        lw = 0;
        return;
      }
      if (line) {
        lines.push(line.replace(/\s+$/, ''));
        line = '';
        lw = 0;
      }
      for (const g of graphemes(word)) {
        const gw = graphemeWidth(g);
        if (lw + gw > width) {
          lines.push(line);
          line = '';
          lw = 0;
        }
        line += g;
        lw += gw;
      }
    });
    lines.push(line.replace(/\s+$/, ''));
  });
  return lines;
}

module.exports = { cpWidth, graphemeWidth, graphemes, textWidth, fit, wrap, setAmbiguousWide };
