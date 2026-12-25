// 로그인된 페이지 안에서 Google batchexecute RPC 를 부른다.
// 세션 토큰(WIZ_global_data.SNlM0e 등)은 페이지 안에서만 쓰고 밖으로 돌려주지 않는다.

export async function rpc(page, rpcid, args, { sourcePath } = {}) {
  const r = await page.evaluate(
    async ({ rpcid, args, sourcePath }) => {
      const w = window.WIZ_global_data;
      if (!w || !w.SNlM0e) return { error: "not-signed-in-or-not-ready" };
      const qs = new URLSearchParams({
        rpcids: rpcid,
        "source-path": sourcePath || location.pathname,
        bl: w.cfb2h,
        "f.sid": w.FdrFJe,
        hl: document.documentElement.lang || "ko",
        _reqid: String(Math.floor(Math.random() * 900000) + 100000),
        rt: "c",
      });
      const body = new URLSearchParams({
        "f.req": JSON.stringify([[[rpcid, JSON.stringify(args), null, "generic"]]]),
        at: w.SNlM0e,
      });
      const res = await fetch((w.eptZe || "/") + "data/batchexecute?" + qs, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body,
        credentials: "include",
      });
      const t = await res.text();
      let data, found = false, err = null;
      for (const line of t.split("\n")) {
        if (!line.startsWith("[")) continue;
        let arr;
        try { arr = JSON.parse(line); } catch { continue; }
        for (const e of arr) {
          if (e[0] === "wrb.fr" && e[1] === rpcid) {
            found = true;
            if (e[2]) data = JSON.parse(e[2]);
            else err = JSON.stringify(e.slice(3)).slice(0, 300);
          } else if (e[0] === "er") err = JSON.stringify(e).slice(0, 300);
        }
      }
      return { status: res.status, found, data, err };
    },
    { rpcid, args, sourcePath },
  );
  if (r.error) throw new Error(`${rpcid}: ${r.error}`);
  if (r.status !== 200 || !r.found || r.data === undefined) {
    throw new Error(`${rpcid}: HTTP ${r.status}${r.err ? " " + r.err : ""}`);
  }
  return r.data;
}

export async function waitReady(page, timeout = 30000) {
  await page.waitForFunction(() => !!(window.WIZ_global_data && window.WIZ_global_data.SNlM0e), undefined, { timeout });
}

// 로그인 페이지로 넘어갔는지 확인한다. 넘어갔으면 사용자에게 맡긴다.
export async function assertSignedIn(page) {
  const url = await page.url();
  if (/accounts\.google\.com/.test(url)) {
    const e = new Error("Google 로그인이 필요합니다. ego-browser 에서 계정에 로그인한 뒤 다시 실행하세요.");
    e.code = "SIGN_IN_REQUIRED";
    throw e;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 초 단위 타임스탬프 배열 [sec, nanos] → ISO
export const ts = (x) => (Array.isArray(x) && typeof x[0] === "number" ? new Date(x[0] * 1000).toISOString() : null);
