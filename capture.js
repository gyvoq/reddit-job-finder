// manual mode: saves every post opened on reddit.com
(() => {
  let lastId = null;
  const tries = {};

  async function check() {
    // post pages only; on listings the first card would be saved by mistake
    if (!/\/comments\//.test(location.pathname)) return;
    const p = document.querySelector("shreddit-post");
    if (!p) return;
    const id = (p.getAttribute("id") || "").replace(/^t3_/, "");
    if (!id || id === lastId || !location.pathname.includes("/comments/" + id)) return;
    const textEl = p.querySelector('[slot="text-body"]') || document.querySelector('[id$="-post-rtjson-content"]');
    const text = textEl ? textEl.innerText.trim() : "";
    // wait for the text to render and retry on the next cycle
    tries[id] = (tries[id] || 0) + 1;
    if (!text && p.getAttribute("post-type") === "text" && tries[id] < 4) return;
    lastId = id;

    const author = p.getAttribute("author");
    const permalink = p.getAttribute("permalink");
    const flairEl = p.querySelector("shreddit-post-flair");
    const link = p.getAttribute("content-href");
    const post = {
      id,
      url: permalink ? "https://www.reddit.com" + permalink : location.href,
      subreddit: (p.getAttribute("subreddit-prefixed-name") || "").replace(/^r\//, ""),
      author,
      profile: author && author !== "[deleted]" ? `https://www.reddit.com/user/${author}` : null,
      flair: flairEl ? flairEl.innerText.trim() || null : null,
      created: p.getAttribute("created-timestamp"),
      title: p.getAttribute("post-title") || document.title,
      text: text.slice(0, 3000),
      link: link && !/reddit\.com/.test(link) ? link : null,
      manual: true,
    };
    try {
      const { posts = {} } = await chrome.storage.local.get("posts");
      if (!posts[id] || posts[id].partial) {
        posts[id] = post;
        await chrome.storage.local.set({ posts });
        showToast(chrome.i18n.getMessage("toastSaved").replace("{0}", Object.keys(posts).length));
      }
    } catch (_) { /* extension was reloaded */ }
  }

  function showToast(msg) {
    const d = document.createElement("div");
    d.textContent = "✓ Reddit Vagas: " + msg;
    d.style.cssText = "position:fixed;bottom:20px;left:20px;z-index:999999;background:#1f8f55;color:#fff;padding:8px 14px;border-radius:6px;font:600 13px system-ui;box-shadow:0 4px 12px rgba(0,0,0,.3)";
    document.body.appendChild(d);
    setTimeout(() => d.remove(), 1800);
  }

  setInterval(check, 1500);
})();
