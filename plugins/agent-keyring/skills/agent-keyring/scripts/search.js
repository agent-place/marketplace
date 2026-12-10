// Ranked item search (BM25) over item metadata (name, user name, website, memo). Never reads passwords.
// Shared by macOS kc.js (loaded with eval) and the Linux build (require). windows/kc.ps1 Get-KsRanked follows the same rules.
// Tokens: lower-cased ASCII letter/digit runs as words; other letters (Hangul, CJK, ...) as character bigrams (a single letter stays as is).
// A query word of 3 or more ASCII characters also matches longer words starting with it (jenk -> jenkins).
// Field weights: name 3, website host 2, whole website 1, user name 1, memo 1. BM25 with k1 1.2, b 0.75.

const KS_SEARCH_WEIGHTS = { name: 3, host: 2, site: 1, user: 1, memo: 1 };
const KS_SEARCH_K1 = 1.2;
const KS_SEARCH_B = 0.75;

/**
 * Host part of a website value (URL, host, jdbc:mysql://host:port/db ...), lower case. Same rule as kc.js siteHost
 * @param {string} site
 * @return {string}
 */
function ksSearchHost(site) {
  let s = String(site || '').trim().toLowerCase();
  const i = s.indexOf('://');
  if (i >= 0) {
    s = s.slice(i + 3);
  }
  s = s.split(/[/?#]/)[0];
  s = s.slice(s.lastIndexOf('@') + 1);
  return s.replace(/:\d*$/, '').replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

/**
 * Search tokens of a text
 * @param {string} text
 * @return {string[]}
 */
function ksSearchTokens(text) {
  const out = [];
  const s = String(text || '').normalize('NFC').toLowerCase();
  const re = /[a-z0-9]+|(?:(?![\x00-\x7f])[\p{L}\p{N}])+/gu;
  let m;
  while ((m = re.exec(s)) !== null) {
    const w = m[0];
    if (/^[a-z0-9]/.test(w)) {
      out.push(w);
      continue;
    }
    const chars = Array.from(w);
    if (chars.length === 1) {
      out.push(w);
    } else {
      for (let k = 0; k + 1 < chars.length; k++) {
        out.push(chars[k] + chars[k + 1]);
      }
    }
  }
  return out;
}

/** Weighted token counts and length of one item */
function ksSearchDoc(it) {
  const tf = new Map();
  let len = 0;
  const add = (text, w) => {
    ksSearchTokens(text).forEach((t) => {
      tf.set(t, (tf.get(t) || 0) + w);
      len += w;
    });
  };
  add(it.name, KS_SEARCH_WEIGHTS.name);
  add(ksSearchHost(it.site), KS_SEARCH_WEIGHTS.host);
  add(it.site, KS_SEARCH_WEIGHTS.site);
  add(it.user, KS_SEARCH_WEIGHTS.user);
  add(it.memo, KS_SEARCH_WEIGHTS.memo);
  return { tf, len };
}

/** Weighted frequency of a query token in a document (exact, or prefix for ASCII words of 3+ characters) */
function ksSearchFreq(doc, q) {
  if (!(q.length >= 3 && /^[a-z0-9]+$/.test(q))) {
    return doc.tf.get(q) || 0;
  }
  let f = 0;
  doc.tf.forEach((c, t) => {
    if (t.startsWith(q)) {
      f += c;
    }
  });
  return f;
}

/**
 * Rank items for a free-text query. Items with no matching token are left out
 * @param {Array<{name: string, user: string, site: string, memo: string}>} items
 * @param {string} query
 * @return {Array<{item: Object, score: number}>} best first (ties by name)
 */
function ksSearchRank(items, query) {
  const qs = Array.from(new Set(ksSearchTokens(query)));
  if (!qs.length || !items.length) {
    return [];
  }
  const docs = items.map(ksSearchDoc);
  const avg = docs.reduce((a, d) => a + d.len, 0) / docs.length || 1;
  const n = docs.length;
  const idf = {};
  qs.forEach((q) => {
    const df = docs.filter((d) => ksSearchFreq(d, q) > 0).length;
    idf[q] = Math.log(1 + (n - df + 0.5) / (df + 0.5));
  });
  const out = [];
  docs.forEach((d, i) => {
    let score = 0;
    qs.forEach((q) => {
      const f = ksSearchFreq(d, q);
      if (f > 0) {
        score += idf[q] * (f * (KS_SEARCH_K1 + 1)) / (f + KS_SEARCH_K1 * (1 - KS_SEARCH_B + KS_SEARCH_B * d.len / avg));
      }
    });
    if (score > 0) {
      out.push({ item: items[i], score });
    }
  });
  return out.sort((a, b) => b.score - a.score || (a.item.name < b.item.name ? -1 : a.item.name > b.item.name ? 1 : 0));
}

if (typeof module !== 'undefined') {
  module.exports = { ksSearchRank, ksSearchTokens, ksSearchHost };
}
