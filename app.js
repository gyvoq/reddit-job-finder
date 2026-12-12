const $ = (id) => document.getElementById(id);

let timerWorker = null;
try { timerWorker = new Worker("timer.js"); } catch (_) {}
const timerWaiters = new Map();
let timerSeq = 0;
if (timerWorker) timerWorker.onmessage = (e) => { const f = timerWaiters.get(e.data); if (f) { timerWaiters.delete(e.data); f(); } };
const sleep = (ms) => new Promise((resolve) => {
  if (!timerWorker) { setTimeout(resolve, ms); return; }
  const id = ++timerSeq;
  timerWaiters.set(id, resolve);
  timerWorker.postMessage({ id, ms });
});
const rand = (a, b) => Math.round((a + Math.random() * Math.max(0, b - a)) * 1000);
const now = () => new Date().toLocaleTimeString(chrome.i18n.getUILanguage());

function log(box, msg, cls = "") {
  const el = $(box);
  const line = document.createElement("div");
  if (cls) line.className = cls;
  line.textContent = `[${now()}] ${msg}`;
  el.appendChild(line);
  while (el.childElementCount > 500) el.removeChild(el.firstElementChild);
  el.scrollTop = el.scrollHeight;
}

function setBusy(btn, on, key) {
  if (on) {
    btn.dataset.label = btn.textContent;
    btn.textContent = L(key);
    btn.classList.add("loading");
    btn.disabled = true;
  } else {
    if (btn.dataset.label) btn.textContent = btn.dataset.label;
    btn.classList.remove("loading");
    btn.disabled = false;
  }
}
async function withBusy(btn, key, fn) {
  setBusy(btn, true, key);
  try { return await fn(); } finally { setBusy(btn, false); }
}

async function store(obj) { await chrome.storage.local.set(obj); }
async function load(keys) { return chrome.storage.local.get(keys); }

async function waitSec(sec, stopFlag, statId = "collectStat") {
  const el = $(statId);
  const waitPrefix = " • " + chrome.i18n.getMessage("waiting").split("{0}")[0];
  const txt = el ? el.textContent : "";
  const cut = txt.indexOf(waitPrefix);
  const base = cut >= 0 ? txt.slice(0, cut) : txt;
  for (let s = sec; s > 0 && !stopFlag(); s--) {
    if (el) el.textContent = `${base} • ${L("waiting", s)}`;
    await sleep(1000);
  }
  if (el) el.textContent = base;
}

let panelTabId = null;
chrome.tabs.getCurrent().then((t) => { panelTabId = t ? t.id : null; }).catch(() => {});
async function focusTab(id) { if (id != null) await chrome.tabs.update(id, { active: true }).catch(() => {}); }

async function savePosts(list) {
  if (!list.length) return;
  const { posts = {} } = await load("posts");
  for (const p of list) posts[p.id] = p;
  await store({ posts });
}

const workTabs = {};

async function waitComplete(tabId, timeoutMs = 40000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return false;
    if (t.status === "complete") return true;
    await sleep(500);
  }
  return false;
}

async function workTab(host) {
  if (workTabs[host]) {
    const t = await chrome.tabs.get(workTabs[host]).catch(() => null);
    if (t) return t.id;
  }
  const tab = await chrome.tabs.create({ url: `https://${host}/`, active: false });
  workTabs[host] = tab.id;
  await waitComplete(tab.id);
  await sleep(2000);
  return tab.id;
}

async function goTo(host, url, extraWait = 3000) {
  const id = await workTab(host);
  await chrome.tabs.update(id, { url });
  await sleep(800);
  await waitComplete(id);
  await sleep(extraWait);
  return id;
}

async function run(tabId, func, args = [], world = "ISOLATED") {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args, world });
  return res ? res.result : null;
}

async function pageScrapeSearch(want) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const found = new Map();
  const grab = () => {
    document.querySelectorAll('a[href*="/comments/"]').forEach((a) => {
      const m = a.href.match(/^https:\/\/www\.reddit\.com\/(r|user|u)\/([^/]+)\/comments\/([a-z0-9]+)/i);
      if (!m) return;
      const id = m[3].toLowerCase();
      let title = (a.innerText || a.getAttribute("aria-label") || "").trim();
      if (/^\d+\s*(comments?|coment[aá]rios?|comentarios?)$/i.test(title)) title = "";
      const prev = found.get(id);
      if (!prev) found.set(id, { id, url: `https://www.reddit.com/${m[1]}/${m[2]}/comments/${id}/`, subreddit: m[2], title });
      else if (title.length > prev.title.length) prev.title = title;
    });
  };
  const el = document.scrollingElement || document.documentElement;
  const t0 = Date.now();

  await wait(2500);
  grab();

  let idle = 0;
  while (idle < 5 && found.size < want && Date.now() - t0 < 15 * 60 * 1000) {
    const before = found.size;
    el.scrollTo(0, el.scrollHeight);
    for (let i = 0; i < 8; i++) {
      await wait(500);
      grab();
      if (found.size > before) break;
    }
    if (found.size === before) {
      el.scrollBy(0, -1500);
      await wait(300);
      el.scrollTo(0, el.scrollHeight);
      await wait(900);
      grab();
    }
    idle = found.size === before ? idle + 1 : 0;
  }
  el.scrollTo(0, 0);

  const body = (document.body.innerText || "").slice(0, 2000);
  const empty = found.size === 0 && /(couldn.t find|no results|nothing found|nenhum resultado|n[aã]o encontr|sin resultados|no se encontr)/i.test(body);
  return { links: [...found.values()].slice(0, want), empty, sample: body.slice(0, 200) };
}

async function pageFetchJson(url) {
  try {
    const r = await fetch(url, { credentials: "include" });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, json, head: json ? "" : text.slice(0, 120) };
  } catch (e) {
    return { status: 0, json: null, head: String(e) };
  }
}

let collecting = false;
let stopCollect = false;
let savedCount = 0;
let progressText = "";

function updateStat() {
  $("collectStat").textContent = L("statSaved", savedCount) + (progressText ? ` • ${progressText}` : "");
}
async function renderOutput() {
  const { posts = {} } = await load("posts");
  const list = Object.values(posts).sort((a, b) => String(b.created).localeCompare(String(a.created)));
  savedCount = list.length;
  $("output").value = JSON.stringify(list, null, 1);
  updateStat();
}
let renderTimer = null;
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; renderOutput(); }, 400);
}
chrome.storage.onChanged.addListener((ch) => { if (ch.posts) scheduleRender(); });

async function searchWithBackoff(url, want, stopFlag) {
  let backoff = 20;
  for (let attempt = 1; attempt <= 4 && !stopFlag(); attempt++) {
    const tabId = await goTo("www.reddit.com", url, 2500);
    await focusTab(tabId);
    let res = null;
    try { res = await run(tabId, pageScrapeSearch, [want]); }
    catch (_) { res = null; delete workTabs["www.reddit.com"]; }
    finally { await focusTab(panelTabId); }
    if (res && res.links.length) return { links: res.links, tabId };
    if (res && res.empty) { log("collectLog", L("noResults"), "mut"); return { links: [], tabId }; }
    log("collectLog", L("searchNotLoaded", res ? res.sample.replace(/\s+/g, " ").slice(0, 80) : "?", backoff, attempt), "err");
    await waitSec(backoff, stopFlag);
    backoff = Math.min(backoff * 2, 300);
  }
  return { links: [], tabId: null };
}

async function fetchInfo(tabId, ids, stopFlag) {
  const out = new Map();
  for (let i = 0; i < ids.length && !stopFlag(); i += 100) {
    const batch = ids.slice(i, i + 100);
    const url = `/api/info.json?raw_json=1&id=${batch.map((x) => "t3_" + x).join(",")}`;
    let backoff = 15;
    for (let attempt = 1; attempt <= 4 && !stopFlag(); attempt++) {
      let res = null;
      try { res = await run(tabId, pageFetchJson, [url]); } catch (_) { res = null; }
      if (res && res.status === 200 && res.json && res.json.data) {
        for (const c of res.json.data.children || []) if (c.data) out.set(c.data.id, c.data);
        break;
      }
      log("collectLog", L("redditHeld", res ? res.status : "?", backoff, attempt), "err");
      await waitSec(backoff, stopFlag);
      backoff = Math.min(backoff * 2, 240);
    }
    if (i + 100 < ids.length) await sleep(rand(1, 2));
  }
  // Fallback: posts que o info.json não devolveu (bloqueio/429/HTML) -> busca um a um
  for (const id of ids) {
    if (stopFlag()) break;
    if (out.has(id)) continue;
    let res = null;
    try { res = await run(tabId, pageFetchJson, [`/comments/${id}.json?raw_json=1&limit=1`]); } catch (_) { res = null; }
    const d = res && res.json && res.json[0] && res.json[0].data && res.json[0].data.children && res.json[0].data.children[0] && res.json[0].data.children[0].data;
    if (d && d.id === id) out.set(id, d);
    else log("collectLog", `fallback ${id}: HTTP ${res ? res.status : "?"} ${res && res.head ? res.head.replace(/\s+/g, " ").slice(0, 60) : ""}`, "err");
    await sleep(rand(1, 2));
  }
  return out;
}

function isGone(d) {
  return d.author === "[deleted]" || !!d.removed_by_category || /^\[(removed|deleted)\]$/i.test((d.selftext || "").trim());
}
function toPost(d) {
  const author = d.author;
  const ext = d.url_overridden_by_dest || (d.is_self ? null : d.url);
  return {
    id: d.id,
    url: "https://www.reddit.com" + d.permalink,
    subreddit: d.subreddit,
    author,
    profile: author && author !== "[deleted]" ? `https://www.reddit.com/user/${author}` : null,
    flair: d.link_flair_text || null,
    created: d.created_utc ? new Date(d.created_utc * 1000).toISOString() : null,
    title: (d.title || "").trim(),
    text: (d.selftext || "").slice(0, 3000),
    link: ext && !/reddit\.com/.test(ext) ? ext : null,
  };
}
function partialPost(l) {
  return { id: l.id, url: l.url, subreddit: l.subreddit, author: null, profile: null, flair: null, created: null, title: l.title, text: "", link: null, partial: true };
}

function splitTerms(line) {
  const out = [];
  let cur = "", inQ = false;
  for (const ch of line) {
    if (ch === '"') inQ = !inQ;
    if ((ch === "," || ch === ";") && !inQ) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out
    .map((t) => (((t.match(/"/g) || []).length % 2) ? t.replace(/"/g, "") : t).trim())
    .filter(Boolean);
}
function buildQueries(text) {
  const queries = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    for (const q of splitTerms(line)) if (!queries.has(q.toLowerCase())) queries.set(q.toLowerCase(), q);
  }
  return [...queries.values()];
}
function parseSubs(text) {
  const out = new Map();
  for (const s of String(text).split(/[\s,;]+/)) {
    const n = s.trim().replace(/^\/?r\//i, "").replace(/\/+$/, "");
    if (/^[A-Za-z0-9_]{2,21}$/.test(n) && !out.has(n.toLowerCase())) out.set(n.toLowerCase(), n);
  }
  return [...out.values()];
}
const RANGES = ["hour", "day", "week", "month", "year", "all"];
function searchUrl(q, range) {
  let u = `https://www.reddit.com/search/?q=${encodeURIComponent(q)}&type=posts`;
  if (range !== "all") u += `&t=${range}`;
  return u;
}
function subSearchUrl(sub, q, range) {
  let u = `https://www.reddit.com/r/${encodeURIComponent(sub)}/search/?q=${encodeURIComponent(q)}&restrict_sr=1&type=posts`;
  if (range !== "all") u += `&t=${range}`;
  return u;
}

async function collect() {
  if (collecting) return;
  collecting = true; stopCollect = false;
  setBusy($("btnCollect"), true, "btnCollecting");
  $("btnStopCollect").hidden = false;
  $("btnClear").disabled = true;
  const stopFlag = () => stopCollect;
  const num = (id, d) => { const v = parseFloat($(id).value); return Number.isFinite(v) && v >= 0 ? v : d; };
  let dMin = num("dMin", 3), dMax = num("dMax", 6);
  if (dMax < dMin) [dMin, dMax] = [dMax, dMin];
  const want = Math.min(Math.max(parseInt($("maxPosts").value, 10) || 100, 1), 500);
  const range = RANGES.includes($("timeRange").value) ? $("timeRange").value : "day";
  const seen = new Set();
  let savedNow = 0;

  try {
    const queries = buildQueries($("queries").value);
    if (!queries.length) { log("collectLog", L("noKeywords"), "err"); return; }
    const subs = parseSubs($("subs").value);
    const jobs = [];
    if (subs.length) {
      for (const s of subs) for (const q of queries) jobs.push({ label: `r/${s} \u2014 ${q}`, url: subSearchUrl(s, q, range) });
    } else {
      for (const q of queries) jobs.push({ label: q, url: searchUrl(q, range) });
    }

    for (const [n, job] of jobs.entries()) {
      if (stopCollect) break;
      progressText = L("progress", n + 1, jobs.length);
      updateStat();
      log("collectLog", L("openingSearch", n + 1, jobs.length, job.label));

      const { links, tabId } = await searchWithBackoff(job.url, want, stopFlag);
      const { posts = {} } = await load("posts");
      const fresh = links.filter((l) => !seen.has(l.id) && !(posts[l.id] && !posts[l.id].partial));
      fresh.forEach((l) => seen.add(l.id));
      log("collectLog", L("foundPosts", links.length, fresh.length), "ok");

      if (fresh.length && tabId != null && !stopCollect) {
        log("collectLog", L("enriching", fresh.length));
        const info = await fetchInfo(tabId, fresh.map((l) => l.id), stopFlag);
        if (!info.size && !stopCollect) log("collectLog", L("enrichFailed"), "err");
        const batch = [];
        let gone = 0;
        for (const l of fresh) {
          const d = info.get(l.id);
          if (!d) { if (!stopCollect) batch.push(partialPost(l)); continue; }
          if (isGone(d)) { gone++; continue; }
          batch.push(toPost(d));
        }
        await savePosts(batch);
        savedNow += batch.length;
        if (gone) log("collectLog", L("removedSkipped", gone), "mut");
      }

      if (n < jobs.length - 1 && !stopCollect) await waitSec(Math.round(rand(dMin, dMax) / 1000), stopFlag);
    }
    log("collectLog", stopCollect ? L("collectStopped", savedNow) : L("collectDone", savedNow), "ok");
  } catch (e) {
    log("collectLog", L("errorPrefix", e.message), "err");
  } finally {
    collecting = false; progressText = "";
    setBusy($("btnCollect"), false);
    $("btnStopCollect").hidden = true;
    setBusy($("btnStopCollect"), false);
    $("btnClear").disabled = false;
    await focusTab(panelTabId);
    await renderOutput();
  }
}

$("btnCollect").onclick = () => collect();
$("btnStopCollect").onclick = () => {
  stopCollect = true;
  const b = $("btnStopCollect");
  if (!b.classList.contains("loading")) setBusy(b, true, "btnStopping");
};
$("btnCopy").onclick = () => withBusy($("btnCopy"), "btnCopying", async () => {
  await navigator.clipboard.writeText($("output").value);
  log("collectLog", L("copiedLog"), "ok");
  const b = $("btnCopy");
  b.classList.remove("loading");
  b.textContent = L("copiedBtn");
  await sleep(1200);
  b.textContent = b.dataset.label;
});
$("btnDownload").onclick = () => {
  const blob = new Blob([$("output").value], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `reddit-posts-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
};
$("btnClear").onclick = () => {
  if (collecting) return;
  return withBusy($("btnClear"), "btnClearing", async () => {
    await store({ posts: {} });
    await renderOutput();
    log("collectLog", L("postsCleared"));
  });
};

let queue = [];
let sending = false;
let stopSend = false;

function userFrom(item) {
  let u = item.username || item.user || item.to || item.profile || "";
  const m = String(u).match(/\/(?:user|u)\/([A-Za-z0-9_-]+)/);
  if (m) u = m[1];
  return String(u).replace(/^\/?u\//, "").trim();
}
function normalizeItem(it) {
  const st = String(it.status || "");
  if (["pending", "sent", "error", "unconfirmed", "already"].includes(st)) return it;
  if (st === "enviado") it.status = "sent";
  else if (st.startsWith("erro")) { it.error = st.replace(/^erro:?\s*/, ""); it.status = "error"; }
  else if (st.startsWith("sem confirmação")) it.status = "unconfirmed";
  else if (st === "já enviado antes") it.status = "already";
  else it.status = "pending";
  return it;
}
function manualUrl(it) {
  return `https://old.reddit.com/message/compose/?to=${encodeURIComponent(it.user)}&subject=${encodeURIComponent(it.subject)}&message=${encodeURIComponent(it.message)}`;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function renderTable() {
  const { sent = {} } = await load("sent");
  const tb = $("sendTable");
  tb.innerHTML = "";
  if (!queue.length) {
    tb.innerHTML = `<tr><td colspan="4" class="empty">${escapeHtml(L("emptyQueue"))}</td></tr>`;
  }
  queue.forEach((it, i) => {
    if (sent[it.user.toLowerCase()] && it.status === "pending") it.status = "already";
    const tr = document.createElement("tr");
    const cls = { sent: "ok", error: "err", unconfirmed: "warn" }[it.status] || "mut";
    const label = L("status_" + it.status) + (it.status === "error" && it.error ? ": " + it.error : "");
    tr.innerHTML = `<td><a href="https://www.reddit.com/user/${encodeURIComponent(it.user)}" target="_blank" rel="noopener">u/${escapeHtml(it.user)}</a></td>
      <td>${escapeHtml(it.subject)}</td><td><span class="badge ${cls}">${escapeHtml(label)}</span></td>
      <td><button class="sec small" data-i="${i}">${escapeHtml(L("btnManual"))}</button></td>`;
    tb.appendChild(tr);
  });
  tb.querySelectorAll("button[data-i]").forEach((b) => {
    b.onclick = () => chrome.tabs.create({ url: manualUrl(queue[+b.dataset.i]) });
  });
  const pend = queue.filter((q) => q.status === "pending").length;
  $("sendStat").textContent = L("listStat", queue.length, pend);
}

$("btnLoad").onclick = () => withBusy($("btnLoad"), "btnLoading", async () => {
  try {
    let arr = JSON.parse($("sendJson").value);
    if (!Array.isArray(arr)) arr = arr.messages || arr.items || [arr];
    queue = arr.map((x) => ({
      user: userFrom(x),
      subject: (x.subject || "Video editor").slice(0, 100),
      message: x.message || x.text || "",
      status: "pending",
    })).filter((x) => x.user && x.message);
    await store({ queue });
    await renderTable();
    $("btnSend").disabled = queue.length === 0;
    log("sendLog", L("loaded", queue.length), "ok");
  } catch (e) {
    log("sendLog", L("invalidJson", e.message), "err");
  }
});

async function pageSendDM(to, subject, text) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const BLOCKED = /(unable to sen[dt]|can.?t send (a )?(message|request)|not able to send|isn.?t accepting messages|não é possível enviar|no puedes enviar)/i;
  const LIMIT = /(too much|too many|rate.?limit|try again (in|later)|doing that too|tente novamente (em|mais)|inténtalo (de nuevo )?(en|más))/i;
  const FAIL = /(something went wrong|failed to send|couldn.?t send|unable to|user doesn.?t exist|algo deu errado)/i;
  const DONE = /(message (has been |was )?(sent|delivered)|your message has been|mensagem enviada|mensaje enviado)/i;
  const CAPTCHA = 'iframe[src*="recaptcha/api2/bframe"], iframe[src*="hcaptcha"][src*="challenge"]';

  // O Reddit novo esconde os campos e o botão dentro de shadow DOM.
  const all = (sel, root = document, out = []) => {
    for (const el of root.querySelectorAll("*")) {
      if (el.matches(sel)) out.push(el);
      if (el.shadowRoot) all(sel, el.shadowRoot, out);
    }
    return out;
  };
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden";
  };
  const up = (n) => n.parentNode instanceof ShadowRoot ? n.parentNode.host : n.parentElement;
  const textOf = (n) => {
    if (n.nodeType === 3) return n.textContent;
    if (n.nodeType !== 1 && n.nodeType !== 11) return "";
    if (/^(SCRIPT|STYLE|TEMPLATE|TEXTAREA|SVG)$/i.test(n.nodeName)) return "";
    let kids = n.shadowRoot ? n.shadowRoot.childNodes : n.childNodes;
    if (n.nodeName === "SLOT" && n.assignedNodes().length) kids = n.assignedNodes();
    return [...kids].map(textOf).join(" ").replace(/\s+/g, " ");
  };
  const messages = () => {
    const out = [];
    const walk = (root) => {
      const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = tw.nextNode(); n; n = tw.nextNode()) {
        const p = n.parentElement;
        const t = n.textContent.trim();
        if (!t || !p || /^(SCRIPT|STYLE|TEMPLATE|TEXTAREA)$/.test(p.nodeName)) continue;
        if ((BLOCKED.test(t) || LIMIT.test(t) || FAIL.test(t) || DONE.test(t)) && visible(p)) out.push(t.slice(0, 160));
      }
      for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
    };
    walk(document.body);
    return out;
  };
  const failure = (t) => {
    if (BLOCKED.test(t)) return { ok: false, kind: "blocked", code: "blocked" };
    if (LIMIT.test(t)) return { ok: false, kind: "ratelimit", raw: t };
    if (FAIL.test(t)) return { ok: false, kind: "other", raw: t };
    return null;
  };

  const loggedOut = () => !!document.querySelector('form.login-form, form#login_login-main, input[name="passwd"]') || /^\/login/.test(location.pathname);
  const findFields = () => {
    const areas = all("textarea").filter((e) => visible(e) && !/captcha/i.test(e.name));
    const body = areas.find((e) => /^(text|message)$/i.test(e.name)) || areas[0];
    if (!body) return null;
    for (let box = up(body); box; box = up(box)) {
      const inputs = all('input:not([type]), input[type="text"]', box).filter((e) => visible(e) && !/captcha|search|^q$/i.test(e.name + " " + e.type));
      if (box.shadowRoot) all('input:not([type]), input[type="text"]', box.shadowRoot, inputs);
      if (inputs.length >= 2) {
        const by = (re) => inputs.find((e) => re.test(e.name));
        return { to: by(/^(to|recipient)/i) || inputs[0], subject: by(/subject|title/i) || inputs[1], body };
      }
    }
    return null;
  };

  let fields = null;
  for (let i = 0; i < 40 && !fields && !loggedOut(); i++) {
    fields = findFields();
    if (!fields) await wait(500);
  }
  if (!fields) {
    if (loggedOut()) return { ok: false, kind: "login", code: "notLogged" };
    const early = messages().map(failure).find(Boolean);
    return early || { ok: false, kind: "noform", code: "noForm" };
  }

  const fill = (el, v) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    el.focus();
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    el.blur();
  };
  await wait(500);
  fill(fields.to, to);
  fill(fields.subject, subject);
  fill(fields.body, text);
  await wait(800);

  if (all(CAPTCHA).some(visible) || all('[name="captcha"]').some((e) => e.type !== "hidden" && visible(e))) {
    return { ok: false, kind: "captcha", code: "captcha" };
  }
  const isSend = (e) => /^(send( message)?|enviar( mensagem| mensaje)?)$/i.test((textOf(e) || e.value || "").trim());
  const findButton = () => {
    for (let box = up(fields.body); box; box = up(box)) {
      const list = all('button, input[type="submit"], [role="button"]', box);
      if (box.shadowRoot) all('button, input[type="submit"], [role="button"]', box.shadowRoot, list);
      const b = list.find((e) => isSend(e) && visible(e));
      if (b) return b;
    }
    return null;
  };
  const disabled = (b) => b.disabled || b.getAttribute("aria-disabled") === "true" || b.hasAttribute("disabled");
  let btn = findButton();
  for (let i = 0; i < 20 && (!btn || disabled(btn)); i++) {
    await wait(500);
    btn = findButton();
  }

  const before = messages();
  const blockedNow = before.find((t) => BLOCKED.test(t));
  if (blockedNow) return failure(blockedNow);
  if (!btn) return { ok: false, kind: "noform", code: "button" };
  if (disabled(btn)) return { ok: false, kind: "noform", code: "disabled" };
  btn.click();

  let empty = 0;
  for (let i = 0; i < 60; i++) {
    await wait(500);
    const old = [...before];
    const fresh = messages().filter((t) => {
      const k = old.indexOf(t);
      if (k < 0) return true;
      old.splice(k, 1);
      return false;
    });
    const bad = fresh.map(failure).find(Boolean);
    if (bad) return bad;
    const oldError = [...document.querySelectorAll("form#compose-message .error")].find((e) => e.textContent.trim() && visible(e));
    if (oldError) return { ok: false, kind: "other", raw: oldError.textContent.trim().slice(0, 160) };
    if (fresh.some((t) => DONE.test(t))) return { ok: true };
    // Campo de mensagem esvaziado e sem erro: o Reddit aceitou o envio.
    empty = fields.body.value === "" ? empty + 1 : 0;
    if (empty >= 6) return { ok: true };
    if (all(CAPTCHA).some(visible)) return { ok: false, kind: "captcha", code: "captcha" };
  }
  return { ok: false, kind: "unconfirmed", code: "unconfirmed" };
}

async function sendOne(it) {
  const tab = await chrome.tabs.create({ url: manualUrl(it), active: true });
  let res;
  try {
    await waitComplete(tab.id);
    await sleep(1500);
    res = await run(tab.id, pageSendDM, [it.user, it.subject, it.message]);
  } catch (e) {
    res = { ok: false, kind: "other", raw: L("err_pageChanged", e.message) };
  }
  if (!res) res = { ok: false, kind: "unconfirmed", code: "unconfirmed" };
  // Fecha a aba quando deu certo (ou vai tentar de novo); nos outros erros ela fica aberta para conferir.
  if (res.ok || res.kind === "ratelimit") await chrome.tabs.remove(tab.id).catch(() => {});
  if (res.kind !== "captcha" && res.kind !== "login") await focusTab(panelTabId);
  return res;
}

function sendErr(r) {
  return r.raw || (r.code ? L("err_" + r.code, r.detail) : "");
}

function parseWait(msg) {
  const m = /(\d+)\s*(minute|second|minuto|segundo)/i.exec(msg || "");
  if (!m) return 120;
  return /min/i.test(m[2]) ? +m[1] * 60 + 15 : +m[1] + 5;
}

$("btnSend").onclick = async () => {
  if (sending) return;
  if (!queue.some((q) => q.status === "pending" || q.status === "error")) return;
  sending = true; stopSend = false;
  setBusy($("btnSend"), true, "btnSending");
  $("btnStopSend").hidden = false;
  const stopFlag = () => stopSend;
  const sMin = +$("sMin").value || 60, sMax = +$("sMax").value || 120;

  try {
    const { sent = {} } = await load("sent");
    let first = true;

    for (const it of queue) {
      if (stopSend) break;
      if (it.status !== "pending" && it.status !== "error") continue;
      it.status = "pending"; it.error = "";
      if (!first) {
        const w = Math.round(rand(sMin, sMax) / 1000);
        log("sendLog", L("waitingNext", w));
        await waitSec(w, stopFlag, "sendStat");
        if (stopSend) break;
      }
      first = false;

      for (let attempt = 1; attempt <= 3 && !stopSend; attempt++) {
        log("sendLog", L("sendingTo", it.user));
        let res;
        try { res = await sendOne(it); } catch (e) { res = { ok: false, kind: "other", raw: e.message }; }

        if (res.ok) {
          it.status = "sent";
          sent[it.user.toLowerCase()] = Date.now();
          await store({ sent });
          log("sendLog", L("sentTo", it.user), "ok");
          break;
        }
        if (res.kind === "ratelimit") {
          const w = parseWait(res.raw);
          log("sendLog", L("rateLimit", w, res.raw), "err");
          await waitSec(w, stopFlag, "sendStat");
          continue;
        }
        if (res.kind === "captcha" || res.kind === "login") {
          it.status = "error"; it.error = sendErr(res);
          stopSend = true;
          log("sendLog", L("stoppedWith", it.error), "err");
          break;
        }
        if (res.kind === "unconfirmed") {
          it.status = "unconfirmed";
          log("sendLog", L("notConfirmed", it.user), "err");
          break;
        }
        it.status = "error"; it.error = sendErr(res).slice(0, 120);
        log("sendLog", res.kind === "blocked" ? L("blockedFor", it.user) : L("failedFor", it.user, sendErr(res)), "err");
        break;
      }
      if (it.status === "pending" && !stopSend) { it.status = "error"; it.error = L("persistentLimit"); }
      await store({ queue });
      await renderTable();
    }
    log("sendLog", stopSend ? L("sendStopped") : L("endOfList"), "ok");
  } catch (e) {
    log("sendLog", L("errorPrefix", e.message), "err");
  } finally {
    sending = false;
    setBusy($("btnSend"), false);
    $("btnSend").disabled = queue.length === 0;
    $("btnStopSend").hidden = true;
    setBusy($("btnStopSend"), false);
    await renderTable();
  }
};
$("btnStopSend").onclick = () => {
  stopSend = true;
  const b = $("btnStopSend");
  if (!b.classList.contains("loading")) setBusy(b, true, "btnStopping");
};
$("btnClearSend").onclick = () => {
  if (sending) return;
  return withBusy($("btnClearSend"), "btnClearing", async () => {
    queue = [];
    $("sendJson").value = "";
    $("sendLog").innerHTML = "";
    await store({ queue: [] });
    await renderTable();
    $("btnSend").disabled = true;
  });
};

const SETTING_IDS = ["queries", "timeRange", "maxPosts", "subs", "dMin", "dMax", "sMin", "sMax"];
async function saveSettings() {
  try {
    const settings2 = {};
    SETTING_IDS.forEach((id) => { settings2[id] = $(id).value; });
    await store({ settings2 });
  } catch (_) {}
}
async function restoreSettings() {
  try {
    const { settings2, settings } = await load(["settings2", "settings"]);
    const legacy = !settings2 && settings && settings.queries;
    const s = settings2 || (legacy ? { queries: settings.queries } : null);
    if (s) {
      SETTING_IDS.forEach((id) => {
        const el = $(id), v = s[id];
        if (v === undefined || v === null) return;
        if (el.tagName === "SELECT") { if ([...el.options].some((o) => o.value === v)) el.value = v; }
        else if (id === "queries" && legacy) el.value = String(v).replace(/,\s*/g, "\n");
        else el.value = v;
      });
    }
  } catch (_) {}
  SETTING_IDS.forEach((id) => { $(id).addEventListener("input", saveSettings); $(id).addEventListener("change", saveSettings); });
}

(async () => {
  await restoreSettings();
  await renderOutput();
  const st = await load("queue");
  if (st.queue) {
    queue = st.queue.map(normalizeItem);
    await renderTable();
    $("btnSend").disabled = queue.length === 0;
  } else {
    await renderTable();
  }
})();
