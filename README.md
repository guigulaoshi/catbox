<h1><img src="platform/web/logo.svg" width="48" align="center" alt=""> CatBox</h1>

**CatBox: build your own AI workspace.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
  <img alt="CatBox: a trip chat with its itinerary page" src="docs/images/hero.png">
</picture>

- **Switch agents anytime**: Antigravity, Claude Code, Codex or any ACP agent, right in the same chat. The new one picks up where the last left off.
- **Everything can be customized**: every chat can grow its own UI, and you can even change CatBox itself from a chat.
- **See everything**: what the agent is doing, what it changed, what's running in the background and how much quota is left — all on screen.

Free and open source (MIT), no registration, works on macOS and Windows (Linux runs in the browser), and connects from your phone.

## Quick start

**Option 1 — Download the desktop app (no Node.js or Git needed)**

First install and sign in to at least one CLI agent (Claude Code, Codex or Antigravity CLI); CatBox does its work through it. Then grab the latest build from [GitHub Releases](https://github.com/guigulaoshi/catbox/releases):

- **macOS (Apple Silicon)**: download `CatBox-macOS-arm64.dmg`, drag `CatBox.app` into `Applications`. Since the build is not notarized by Apple, on first launch right-click `CatBox.app` → **Open** (or run `xattr -cr /Applications/CatBox.app`).
- **Windows (x64 portable)**: download `CatBox-Windows-x64.zip`, unzip anywhere and double-click `CatBox.exe` (no admin required). If Windows SmartScreen prompts on first run, click **More info → Run anyway**.
- **Updates and data**: these two desktop packages don't announce new versions; to update, download the new package and replace the app. Chats live in `~/CatBox/chats/`, templates and skills you add in `~/CatBox/templates/` and `~/CatBox/skills/`, settings and runtime data in `~/.catbox/`; replacing the app leaves them all alone. See the [install guide](INSTALL.md#desktop-packages-dmg--zip).
- **Android**: install `CatBox.apk` from Releases and pair with your computer over LAN or Tailscale.

**Option 2 — Install from source via your CLI agent**

Just send this to your usual CLI agent:

> Install github.com/guigulaoshi/catbox on my computer and make sure it works.

Once installed, it's a regular desktop app (available for both Mac and Windows). Just open it and start using it. Want to connect remotely from your phone? Just ask CatBox on your computer. You'll need at least one signed-in CLI agent installed (Antigravity CLI, Claude Code CLI, or Codex CLI).

## Switch agents mid-chat

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/switch-dark.png">
  <img alt="Pick any agent, model and effort, with quota left at a glance" src="docs/images/switch.png">
</picture>

Hit a usage limit on Antigravity, or want Claude to take a second look? No need to start over. Just switch right at the bottom of the current chat. CatBox automatically puts together a handoff so the next agent picks up right where the last one left off.

## Every chat comes with its own UI

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/apps-dark.png">
  <img alt="A video chat with its own timeline editor" src="docs/images/apps.png">
</picture>

Plan a trip and you get an itinerary page with a route map right next to the chat; edit a video and you get a draggable timeline; make printable play props and you get a live print preview with one-click printing. The interface refreshes live while your agent works, and scheduled tasks keep running on time even when you're away from your desk.

Here are ready-to-use templates and a shared skill to try:

- **[TravelCat](https://github.com/guigulaoshi/travelcat)** (template): Tell it where and when you're going, and it builds a mobile-friendly trip page with day-by-day route maps, booking QR codes, a packing list, and a budget.
- **[CupCat](https://github.com/guigulaoshi/cupcat)** (template): A one-person video studio. Edit by chatting, record with a teleprompter, multistream to six platforms at once with a unified chat feed, and see all your analytics on one page.
- **[CatMoney](https://github.com/guigulaoshi/catmoney)** (shared skill): Printable play money for kids. Pick the denominations and bank name, get a properly aligned double-sided PDF, print, and cut.

Want to install all three at once? Just tell CatBox:

> Install github.com/guigulaoshi/travelcat, github.com/guigulaoshi/cupcat and github.com/guigulaoshi/catmoney into my CatBox.

You can also install templates and skills made by others: paste a GitHub link in Settings › General › Templates and skills (not official, use at your own risk). Put your own on GitHub and others can install it the same way; see the [template guide](platform/docs/templates.md).

For topics you don't want to keep, check Incognito when creating a chat: it stays out of backups, can be hidden from the list in one tap, and is gone for good when deleted.

## Access from your phone or any browser

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-dark.png">
  <img alt="Your chats, a trip chat and its itinerary, on a phone" src="docs/images/phone.png">
</picture>

The desktop app is a server running on your own computer. As long as CatBox is open, you can access it from your phone or any browser. Pair once over [Tailscale](https://tailscale.com) and keep using it from anywhere, with no sign-up needed. One phone can connect to multiple computers (like a Mac at home and a Windows PC at work). Android has a dedicated app (just ask CatBox to install it for you), and iPhone, iPad, or another computer can open it straight in the browser.

## Customize it however you like

CatBox is small by design and written so agents can easily reshape it, including CatBox itself. Want a new tab, a custom template, or a different layout? Just ask in the CatBox chat. It edits the code, tests everything on a separate staging copy first, and only switches you over once it works.

[Install guide](INSTALL.md#english-for-agents) · [Design](docs/design.md) · [简体中文](README.zh.md) · [MIT License](LICENSE)
