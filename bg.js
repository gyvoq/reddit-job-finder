function openPanel() {
  chrome.tabs.create({ url: chrome.runtime.getURL("app.html") });
}

chrome.action.onClicked.addListener(openPanel);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "openPanel") openPanel();
});
