# Reddit Vagas

A Chrome extension that digs through Reddit posts from the last 24h and helps you message the people who posted them. I built it for freelancers who spend their days hunting for jobs and clients by hand.

## What it does

- **Search and collect:** searches the terms you want (Relevance + Today), opens each post and saves the title, author, flair, text and date.
- **Manual mode:** any post you open on `reddit.com` is saved automatically. Just browse normally.
- **JSON export:** copy or download everything with one click.
- **Sends DMs:** load a JSON list and it sends the messages through `old.reddit.com`, with a random delay between each one.
- **Fewer headaches:** it won't message the same person twice, waits when Reddit asks you to slow down, and stops if a captcha shows up or you get logged out.
- **Plan B:** if a send fails, the "Open manually" button opens the message ready to go so you can send it yourself.

## Languages

The panel follows your browser language: Portuguese, English or Spanish. Any other language falls back to English.

## Installation

1. Click the green **Code** button on this page, then **Download ZIP**.
2. Extract the ZIP anywhere on your computer.
3. Open `chrome://extensions` and turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the extracted folder (the one that contains `manifest.json`).
5. Click the extension icon to open the panel.

Important: keep a `reddit.com` tab open and logged in on the same Chrome. The extension uses it to search and send.

## How to use

### Collect posts

1. Write your searches, one per line (e.g. `video editor`).
2. Set how many posts to open (`0` = all).
3. Click **Collect**. If you already have a Reddit search open, use **Collect from open search**.
4. Copy or download the JSON.

### Personalize with AI

1. Paste the collected JSON into an AI (ChatGPT, Claude, DeepSeek...).
2. Ask something like:

> Filter the job posts that match [your criteria] and write a personalized message for each one. Reply with JSON only, in this format: `[{"profile":"https://www.reddit.com/user/USERNAME","subject":"Subject","message":"Message"}]`

3. Copy the JSON the AI gives you and use it in the next step.

### Send messages

Paste the JSON from the AI (or one written by hand) into the panel and click **Load list**:

```json
[
  {
    "user": "some_username",
    "subject": "Video editor",
    "message": "Hi! I saw your post and I can help with the editing..."
  }
]
```

The user can also come as `username`, `to` or the profile URL (`profile`). Then just click **Send all** and follow the log.

## Files

| File | What it's for |
|---|---|
| `manifest.json` | Configuration and permissions |
| `bg.js` | Opens the panel when you click the icon |
| `app.html` / `app.js` | The panel: collecting, exporting and sending |
| `capture.js` | Saves posts in manual mode |
| `i18n.js` and `_locales/` | Translations (pt-BR, en, es) |
| `timer.js` | Keeps wait times accurate even with the tab in the background |

## Good to know

- Automated mass messaging may go against Reddit's rules and get your account suspended. Take it easy, personalize your text and send only a few per day.
- If Reddit changes its page layout, collecting may break. If that happens, open an issue.
- Your data stays in your browser (`chrome.storage.local`). Nothing is sent to any server.
- Independent project, not affiliated with Reddit.
