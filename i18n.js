const L = (key, ...args) => {
  let s = chrome.i18n.getMessage(key) || key;
  args.forEach((a, i) => { s = s.split(`{${i}}`).join(a); });
  return s;
};
document.documentElement.lang = chrome.i18n.getUILanguage();
document.querySelectorAll("[data-i18n]").forEach((e) => { e.textContent = L(e.dataset.i18n); });
document.querySelectorAll("[data-i18n-html]").forEach((e) => { e.innerHTML = L(e.dataset.i18nHtml); });
document.querySelectorAll("[data-i18n-aria]").forEach((e) => { e.setAttribute("aria-label", L(e.dataset.i18nAria)); });
document.querySelectorAll("[data-i18n-empty]").forEach((e) => { e.setAttribute("data-empty", L(e.dataset.i18nEmpty)); });
