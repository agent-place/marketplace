// Item search over metadata (name, user name, website, memo). Never reads passwords.
// Shared by macOS kc.js (loaded with eval) and the Linux build (require). windows/kc.ps1 follows the same rules (Get-KsRanked, Get-KsSearchList).
// List rules (ksSearchList):
//   --site URL: items whose website host equals the URL host, or one is a subdomain of the other, form the main group. The host is a gate, not a score:
//     a different host never joins the group however many words it shares (github.evil-example.com never gets github.com).
//     Group order: host tier (same host, then domain), port tier (same, unknown, different), path tier (URL path starts with the item path, no item path,
//     different path), then BM25 over the query words plus URL tokens (common tokens like https, www, com left out), then name.
//   --any with --site: items found only by the query words or --match follow as "other candidates" (different address). URL tokens are not used for them.
//   --match: substring filter (name, user name, website, memo); with --any and --site it is an alternative instead.
//   --query without --site: BM25 order of matching items.
// Tokens: lower-cased ASCII letter/digit runs as words; other letters (Hangul, CJK, ...) as character bigrams (a single letter stays as is).
// A query word of 3 or more ASCII characters also matches longer words starting with it (jenk -> jenkins).
// Field weights: name 3, website host 2, whole website 1, user name 1, memo 1. BM25 with k1 1.2, b 0.75.

const KS_SEARCH_WEIGHTS = { name: 3, host: 2, site: 1, user: 1, memo: 1 };
const KS_SEARCH_K1 = 1.2;
const KS_SEARCH_B = 0.75;
// URL tokens too common to tell items apart
const KS_SEARCH_URL_STOP = new Set(['http', 'https', 'www', 'com', 'net', 'org', 'co', 'kr', 'jp', 'io', 'html', 'htm', 'php']);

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
 * BM25 score of every item for a free-text query (0 when no query token matches)
 * @param {Array<{name: string, user: string, site: string, memo: string}>} items
 * @param {string|string[]} query text or tokens
 * @return {number[]} aligned with items
 */
function ksSearchScores(items, query) {
  const qs = Array.from(new Set(Array.isArray(query) ? query : ksSearchTokens(query)));
  if (!qs.length || !items.length) {
    return items.map(() => 0);
  }
  const docs = items.map(ksSearchDoc);
  const avg = docs.reduce((a, d) => a + d.len, 0) / docs.length || 1;
  const n = docs.length;
  const idf = {};
  qs.forEach((q) => {
    const df = docs.filter((d) => ksSearchFreq(d, q) > 0).length;
    idf[q] = Math.log(1 + (n - df + 0.5) / (df + 0.5));
  });
  return docs.map((d) => {
    let score = 0;
    qs.forEach((q) => {
      const f = ksSearchFreq(d, q);
      if (f > 0) {
        score += idf[q] * (f * (KS_SEARCH_K1 + 1)) / (f + KS_SEARCH_K1 * (1 - KS_SEARCH_B + KS_SEARCH_B * d.len / avg));
      }
    });
    return score;
  });
}

const ksSearchByName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Rank items for a free-text query. Items with no matching token are left out
 * @return {Array<{item: Object, score: number}>} best first (ties by name)
 */
function ksSearchRank(items, query) {
  const scores = ksSearchScores(items, query);
  return items.map((item, i) => ({ item, score: scores[i] })).filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || ksSearchByName(a.item.name, b.item.name));
}

/**
 * Host, port and path of a website value. Port defaults to 443 / 80 for https / http, otherwise '' when not written
 * @param {string} site
 * @return {{host: string, port: string, path: string}}
 */
function ksSearchUrl(site) {
  let s = String(site || '').trim().toLowerCase();
  let scheme = '';
  const i = s.indexOf('://');
  if (i >= 0) {
    scheme = s.slice(0, i);
    s = s.slice(i + 3);
  }
  const cut = s.search(/[/?#]/);
  let auth = cut >= 0 ? s.slice(0, cut) : s;
  const rest = cut >= 0 ? s.slice(cut) : '';
  auth = auth.slice(auth.lastIndexOf('@') + 1);
  let port = '';
  const pm = /:(\d+)$/.exec(auth);
  if (pm) {
    port = pm[1];
    auth = auth.slice(0, pm.index);
  } else {
    auth = auth.replace(/:$/, '');
  }
  const host = auth.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!port) {
    port = scheme === 'https' ? '443' : scheme === 'http' ? '80' : '';
  }
  return { host, port, path: rest.split(/[?#]/)[0].replace(/\/+$/, '') };
}

/**
 * Address tier of an item for a target URL (lower is closer), or -1 when the host does not match
 * @return {number}
 */
function ksSearchTier(target, site) {
  const it = ksSearchUrl(site);
  if (!target.host || !it.host) {
    return -1;
  }
  const sub = (a, b) => a.endsWith(`.${b}`) && b.includes('.');
  let host;
  if (target.host === it.host) {
    host = 0;
  } else if (sub(target.host, it.host) || sub(it.host, target.host)) {
    host = 1;
  } else {
    return -1;
  }
  const port = target.port && it.port ? (target.port === it.port ? 0 : 2) : 1;
  const path = !it.path ? 1 : target.path === it.path || target.path.startsWith(`${it.path}/`) ? 0 : 2;
  return host * 9 + port * 3 + path;
}

/** Substring match on name, user name, website and memo (case-insensitive). Same rule as --match */
function ksSearchMatch(it, match) {
  const w = String(match || '').toLowerCase();
  return [it.name, it.user, it.site, it.memo].some((f) => String(f || '').toLowerCase().includes(w));
}

/**
 * Filtered list (see the rules at the top)
 * @param {Array<{name: string, user: string, site: string, memo: string}>} items
 * @param {{site?: string, match?: string, query?: string, any?: boolean, top?: number}} o
 * @return {{main: Object[], others: Object[]}} others: different-address candidates (only with site and any)
 */
function ksSearchList(items, o) {
  const site = o.site || '';
  const match = o.match || '';
  const query = o.query || '';
  const top = o.top || 0;
  const cap = (a) => (top ? a.slice(0, top) : a);
  if (!site) {
    const pool = items.filter((it) => !match || ksSearchMatch(it, match));
    if (!query) {
      return { main: cap(pool.slice().sort((a, b) => ksSearchByName(a.name, b.name))), others: [] };
    }
    return { main: cap(ksSearchRank(pool, query).map((r) => r.item)), others: [] };
  }
  const target = ksSearchUrl(site);
  const pool = o.any ? items : items.filter((it) => !match || ksSearchMatch(it, match));
  const urlTokens = ksSearchTokens(`${target.host} ${target.path} ${target.port}`).filter((t) => !KS_SEARCH_URL_STOP.has(t));
  const scores = ksSearchScores(pool, ksSearchTokens(query).concat(urlTokens));
  const main = [];
  pool.forEach((it, i) => {
    const tier = ksSearchTier(target, it.site);
    if (tier >= 0) {
      main.push({ it, tier, score: scores[i] });
    }
  });
  main.sort((a, b) => a.tier - b.tier || b.score - a.score || ksSearchByName(a.it.name, b.it.name));
  let others = [];
  if (o.any && (query || match)) {
    const inMain = new Set(main.map((x) => x.it));
    const rest = pool.filter((it) => !inMain.has(it));
    const qs = query ? ksSearchScores(rest, query) : rest.map(() => 0);
    others = rest.map((it, i) => ({ it, score: qs[i], hit: qs[i] > 0 || (match && ksSearchMatch(it, match)) }))
      .filter((x) => x.hit).sort((a, b) => b.score - a.score || ksSearchByName(a.it.name, b.it.name)).map((x) => x.it);
  }
  const m = cap(main.map((x) => x.it));
  return { main: m, others: top ? others.slice(0, Math.max(0, top - m.length)) : others };
}

if (typeof module !== 'undefined') {
  module.exports = { ksSearchRank, ksSearchScores, ksSearchTokens, ksSearchHost, ksSearchUrl, ksSearchTier, ksSearchList };
}
