const $ = (id) => document.getElementById(id);
// timers in a worker: chrome throttles timers in background tabs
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
  el.scrollTop = el.scrollHeight;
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
async function savePost(post) {
  const { posts = {} } = await load("posts"); // always re-read: manual mode writes here too
  posts[post.id] = post;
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

// runs inside the reddit page (no access to the extension scope)
async function pageScrapeSearch(want, known) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const knownSet = new Set(known);
  const found = new Map();
  const grab = () => {
    document.querySelectorAll('a[href*="/comments/"]').forEach((a) => {
      const m = a.href.match(/^https:\/\/www\.reddit\.com\/(r|user|u)\/([^/]+)\/comments\/([a-z0-9]+)/i);
      if (!m) return;
      const id = m[3];
      const title = (a.innerText || a.getAttribute("aria-label") || "").trim();
      const prev = found.get(id);
      if (!prev || title.length > prev.title.length) {
        found.set(id, { id, url: `https://www.reddit.com/${m[1]}/${m[2]}/comments/${id}/`, subreddit: m[2], title });
      }
    });
  };
  const countNew = () => [...found.keys()].filter((id) => !knownSet.has(id)).length;
  const el = document.scrollingElement || document.documentElement;

  await wait(2000);
  grab();
  let stale = 0;
  for (let round = 0; round < 80 && stale < 4; round++) {
    if (want > 0 && countNew() >= want) break;
    const before = found.size;
    if (stale > 0) { el.scrollTo(0, Math.max(0, el.scrollHeight - 1200)); await wait(400); } // "shake" to trigger loading
    el.scrollTo(0, el.scrollHeight);
    await wait(2200);
    grab();
    stale = found.size === before ? stale + 1 : 0;
  }
  el.scrollTo(0, 0);

  const body = (document.body.innerText || "").slice(0, 2000);
  const empty = found.size === 0 && /(couldn.t find|no results|nothing found|nenhum resultado|n[aã]o encontr|sin resultados|no se encontr)/i.test(body);
  return { links: [...found.values()], empty, sample: body.slice(0, 200) };
}

let collecting = false;
let stopCollect = false;

async function renderOutput() {
  const { posts = {} } = await load("posts");
  const list = Object.values(posts).sort((a, b) => String(b.created).localeCompare(String(a.created)));
  $("output").value = JSON.stringify(list, null, 1);
  $("collectStat").textContent = L("statSaved", list.length) + (progressText ? ` • ${L("statOpening", progressText)}` : "");
}

async function searchWithBackoff(url, want, known, stopFlag) {
  let backoff = 20;
  for (let attempt = 1; attempt <= 5 && !stopFlag(); attempt++) {
    const id = await goTo("www.reddit.com", url, 3000);
    await focusTab(id); // a hidden tab doesn't load more results on scroll
    let res = null;
    try { res = await run(id, pageScrapeSearch, [want, known]); }
    finally { await focusTab(panelTabId); }
    if (res && res.links.length) return res.links;
    if (res && res.empty) return [];
    log("collectLog", L("searchNotLoaded", res ? res.sample.replace(/\s+/g, " ").slice(0, 80) : "?", backoff, attempt), "err");
    await waitSec(backoff, stopFlag);
    backoff = Math.min(backoff * 2, 600);
  }
  return [];
}

// runs on old.reddit: fetches the post html without opening the page
async function pageFetchHtml(url) {
  try {
    const r = await fetch(url, { credentials: "include" });
    return { status: r.status, html: await r.text() };
  } catch (e) {
    return { status: 0, html: String(e) };
  }
}

function parseOldPost(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const t = doc.querySelector("#siteTable .thing.link") || doc.querySelector(".thing.link");
  if (!t) return null;
  const md = t.querySelector(".expando .usertext-body .md") || t.querySelector(".usertext-body .md");
  const text = md ? md.textContent.trim() : "";
  const ts = +t.getAttribute("data-timestamp");
  const url = t.getAttribute("data-url") || "";
  return {
    title: (t.querySelector("a.title") || {}).textContent || "",
    author: t.getAttribute("data-author"),
    subreddit: t.getAttribute("data-subreddit"),
    permalink: t.getAttribute("data-permalink"),
    created: ts ? new Date(ts).toISOString() : null,
    flair: ((t.querySelector(".linkflairlabel") || {}).textContent || "").trim() || null,
    link: url.startsWith("http") ? url : null,
    text,
    removed: /^\[(removed|deleted)\]$/i.test(text),
  };
}

// null = skip; { unreadable: true } = save with the search title only
async function postWithBackoff(postId, stopFlag) {
  let backoff = 30;
  const tabId = await workTab("old.reddit.com");
  for (let attempt = 1; attempt <= 4 && !stopFlag(); attempt++) {
    const res = await run(tabId, pageFetchHtml, [`https://old.reddit.com/comments/${postId}/`]);
    if (res && res.status === 200) {
      const d = parseOldPost(res.html);
      if (d) return d;
      return { unreadable: true }; // nsfw, private or restricted community
    }
    if (res && [401, 403, 404, 410].includes(res.status)) {
      log("collectLog", L("postUnavailable", res.status), "mut");
      return null;
    }
    log("collectLog", L("redditHeld", res ? res.status : "?", backoff, attempt), "err");
    await waitSec(backoff, stopFlag);
    backoff = Math.min(backoff * 2, 300);
  }
  return { unreadable: true };
}

chrome.storage.onChanged.addListener((ch) => { if (ch.posts) renderOutput(); });

let progressText = "";

async function collect(useOpenTab) {
  collecting = true; stopCollect = false;
  $("btnCollect").disabled = true; $("btnCollectTab").disabled = true; $("btnStopCollect").disabled = false;
  const stopFlag = () => stopCollect;
  const cMin = +$("cMin").value || 3, cMax = +$("cMax").value || 6;
  const want = Math.max(0, parseInt($("maxPosts").value, 10) || 0);
  const openEach = $("openEach").checked;
  const cutoff = Date.now() - 24 * 3600 * 1000;

  try {
    let urls = [];
    if (useOpenTab) {
      const tabs = (await chrome.tabs.query({ url: "https://www.reddit.com/*" }))
        .filter((t) => !Object.values(workTabs).includes(t.id) && /\/search/.test(t.url))
        .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
      if (!tabs.length) { log("collectLog", L("noSearchTab"), "err"); return; }
      urls = [tabs[0].url];
      log("collectLog", L("usingOpenTab", tabs[0].url));
    } else {
      urls = $("queries").value.split("\n").map((s) => s.trim()).filter(Boolean)
        .map((q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}&type=posts&t=day`);
    }

    for (const url of urls) {
      if (stopCollect) break;
      const { posts = {} } = await load("posts");
      const known = Object.keys(posts).filter((id) => !posts[id].partial);
      log("collectLog", L("openingSearch", url));
      const links = await searchWithBackoff(url, want, known, stopFlag);
      let novos = links.filter((l) => !known.includes(l.id));
      if (want > 0) novos = novos.slice(0, want);
      log("collectLog", L("foundPosts", links.length, novos.length), "ok");

      for (const [i, l] of novos.entries()) {
        if (stopCollect) break;
        progressText = `${i + 1}/${novos.length}`;
        await renderOutput();
        if (!openEach) {
          await savePost({ ...l, author: null, profile: null, text: "", created: null, partial: true });
          continue;
        }
        await sleep(rand(cMin, cMax));
        log("collectLog", L("openingPost", (l.title || l.url).slice(0, 80)));
        const d = await postWithBackoff(l.id, stopFlag);
        if (!d) continue;
        if (d.unreadable) {
          await savePost({ id: l.id, url: l.url, subreddit: l.subreddit, author: null, profile: null, flair: null, created: null, title: l.title, text: "", link: null, partial: true });
          log("collectLog", L("postUnreadable"), "mut");
          continue;
        }
        if (d.removed) { log("collectLog", L("removedPost"), "mut"); continue; }
        if (d.created && new Date(d.created).getTime() < cutoff) { log("collectLog", L("olderThan24"), "mut"); continue; }
        await savePost({
          id: l.id,
          url: d.permalink ? "https://www.reddit.com" + d.permalink : l.url,
          subreddit: d.subreddit || l.subreddit,
          author: d.author,
          profile: d.author && d.author !== "[deleted]" ? `https://www.reddit.com/user/${d.author}` : null,
          flair: d.flair,
          created: d.created,
          title: (d.title || l.title).trim(),
          text: (d.text || "").slice(0, 3000),
          link: d.link && !/reddit\.com/.test(d.link) ? d.link : null,
        });
      }
    }
    log("collectLog", stopCollect ? L("collectStopped") : L("collectDone"), "ok");
  } catch (e) {
    log("collectLog", L("errorPrefix", e.message), "err");
  } finally {
    collecting = false; progressText = "";
    $("btnCollect").disabled = false; $("btnCollectTab").disabled = false; $("btnStopCollect").disabled = true;
    await focusTab(panelTabId);
    await renderOutput();
  }
}

$("btnCollect").onclick = () => collect(false);
$("btnCollectTab").onclick = () => collect(true);
$("btnStopCollect").onclick = () => { stopCollect = true; };
$("btnCopy").onclick = async () => {
  await navigator.clipboard.writeText($("output").value);
  log("collectLog", L("copiedLog"), "ok");
  const b = $("btnCopy");
  b.textContent = L("copiedBtn");
  setTimeout(() => { b.textContent = L("btnCopy"); }, 1500);
};
$("btnDownload").onclick = () => {
  const blob = new Blob([$("output").value], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `reddit-posts-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
};
$("btnClear").onclick = async () => {
  if (collecting) return;
  await store({ posts: {} });
  await renderOutput();
  log("collectLog", L("postsCleared"));
};

// sending goes through old.reddit.com, which still has private messages
let queue = [];
let sending = false;
let stopSend = false;

function userFrom(item) {
  let u = item.username || item.user || item.to || item.profile || "";
  const m = String(u).match(/\/(?:user|u)\/([A-Za-z0-9_-]+)/);
  if (m) u = m[1];
  return String(u).replace(/^\/?u\//, "").trim();
}
// queues saved by older versions stored the status in portuguese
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

$("btnLoad").onclick = async () => {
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
};

// runs on old.reddit: fills the form, clicks send and waits for confirmation
async function pageSendDM(to, subject, text) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sample = () => (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 150);
  const visible = (e) => { const st = getComputedStyle(e); return st.display !== "none" && st.visibility !== "hidden"; };

  const loggedOut = () => !!document.querySelector('form.login-form, form#login_login-main, input[name="passwd"]');
  let form = null;
  for (let i = 0; i < 20 && !form && !loggedOut(); i++) {
    form = document.querySelector("form#compose-message") || document.querySelector('form[action*="compose"]');
    if (!form) await wait(500);
  }
  if (!form) {
    const out = loggedOut();
    return out ? { ok: false, kind: "login", code: "notLogged" } : { ok: false, kind: "noform", code: "noForm", detail: sample() };
  }
  const fill = (name, v) => {
    const el = form.querySelector(`[name="${name}"]`);
    if (!el) return false;
    el.value = v;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };
  if (!fill("to", to) || !fill("subject", subject) || !fill("text", text)) {
    return { ok: false, kind: "noform", code: "fields" };
  }
  const cap = form.querySelector('[name="captcha"]');
  if (cap && cap.type !== "hidden" && visible(cap)) {
    return { ok: false, kind: "captcha", code: "captcha" };
  }
  const btn = form.querySelector('button[type="submit"], input[type="submit"]');
  if (!btn) return { ok: false, kind: "noform", code: "button" };
  btn.click();

  for (let i = 0; i < 60; i++) {
    await wait(500);
    const st = form.querySelector(".status");
    if (st && /(delivered|message sent|enviad|entreg)/i.test(st.textContent)) return { ok: true };
    const errEl = [...form.querySelectorAll(".error")].find((e) => e.textContent.trim() && visible(e));
    if (errEl) {
      const t = errEl.textContent.trim().slice(0, 160);
      return { ok: false, kind: /(too much|try again|tente novamente|int[eé]nta)/i.test(t) ? "ratelimit" : "other", raw: t };
    }
  }
  return { ok: false, kind: "unconfirmed", code: "unconfirmed" };
}

async function sendOne(it) {
  const tabId = await goTo("old.reddit.com", "https://old.reddit.com/message/compose/", 1500);
  try {
    return await run(tabId, pageSendDM, [it.user, it.subject, it.message]);
  } catch (e) {
    return { ok: false, kind: "other", raw: L("err_pageChanged", e.message) };
  }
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
  $("btnSend").disabled = true; $("btnStopSend").disabled = false;
  const stopFlag = () => stopSend;
  const sMin = +$("sMin").value || 60, sMax = +$("sMax").value || 120;

  try {
    const { sent = {} } = await load("sent");
    let first = true;

    for (const it of queue) {
      if (stopSend) break;
      if (it.status !== "pending" && it.status !== "error") continue; // old errors are retried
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
        log("sendLog", L("failedFor", it.user, sendErr(res)), "err");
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
    $("btnSend").disabled = false; $("btnStopSend").disabled = true;
    await renderTable();
  }
};
$("btnStopSend").onclick = () => { stopSend = true; };
$("btnClearSend").onclick = async () => {
  if (sending) return;
  queue = [];
  $("sendJson").value = "";
  $("sendLog").innerHTML = "";
  await store({ queue: [] });
  await renderTable();
  $("btnSend").disabled = true;
};

(async () => {
  await renderOutput();
  const st = await load("queue");
  if (st.queue) {
    queue = st.queue.map(normalizeItem);
    await renderTable();
    $("btnSend").disabled = queue.length === 0;
  }
})();
