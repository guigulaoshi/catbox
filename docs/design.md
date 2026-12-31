# CatBox design

[中文](design.zh.md)

## Design principle: in your control, in plain sight

1. **In your control** (everything can be customized): features, UI, which agent to use and your data are all up to you — change, switch or stop anything, and your data stays on your own machine.
2. **In plain sight**: what the agent is doing, what it has done and how much is left are visible right in the UI — no digging through logs, no guessing.

Check every feature and UI change against these two. If something falls short, fix it; if it can't be fixed, say so clearly in the UI.

## 1. A thin platform; agents do the work

The work is done by the agent CLIs you already use (Claude Code, Codex, Antigravity, or any ACP agent). CatBox only manages the chat list, the UI, session switching, on-demand services, schedules and cross-chat messaging.

## 2. Three concepts: template, chat, tab

- **Template**: a fixed set of tabs, skills and services (`templates/<name>/template.json` + `SKILL.md`). It also runs outside CatBox in other agent apps, and its first step is always to open its own UI. Code for other agent apps lives only in the template's `compat/`.
- **Chat**: a directory whose `.catbox/chat.json` names its template; chats can nest. The root chat (`chats/猫窝/`) manages CatBox itself.
- **Tab**: a page in the right pane, defined by the template or added by the chat itself (`tabs` in its `chat.json`), always followed by a "System" tab.

## 3. Three tiers of data

| Tier | What | Where | Goes to |
|---|---|---|---|
| Code | Programs and general methods, without personal preferences or personal information | `platform/`, `templates/`, `skills/` | A Git repository |
| Personal data | Irreplaceable: context, docs, todos, schedules, chat history, generated pages and drafts; the chat list, the settings you chose and archived chats | `chats/` (CatBox's own in `chats/.catbox/`); your agents' settings (secrets removed) and memory | Hourly incremental snapshots (`platform/bin/snapshot.mjs`, stored on Google Drive or a folder you pick in Settings › Connections › Backup & Repository; or pick your own whole-computer backup such as Time Machine) |
| Replaceable | Keys and sign-ins, paired devices, logs, caches, dependencies, models, build output, media that already lives elsewhere; every video file (matched by extension, finished cuts included, so keep your own copy) | `runtime/`, `tools/`, each chat's `.local/` | Not backed up |

- A chat's `.local/` holds replaceable things; a template lists anything irreplaceable in there under `backup.keep` in `template.json`, and snapshots include it.
- **Incognito exception**: chats created in incognito mode (`hidden: true` + `.catbox-nobackup`, inherited by child chats) are excluded from snapshots (names and paths too) and the archive bin; deleting them permanently erases local files and caches immediately.
- Keys live only in `runtime/`: never in Git or snapshots, and never served by the file viewer. If lost, re-authorize in Settings › Connections.

## 4. Rule boundaries and prompts

- **System rules vs. personal rules**: rules driven by objective reasons (technical limits, security baselines, cross-platform/tool mechanics, preventing data loss or accidental actions) belong in **system rules** (platform, templates, skills); rules driven by personal preference (language habits, personal workflow, identity/family boundaries, local hardware setup) belong in **personal rules** under `chats/**/AGENTS.md`.
- Skills, guidelines, instructions and comments state current rules only: no case history, and no real people or events as examples. When an example is needed, invent a generic one.

## 5. Security

- The main service listens only on `127.0.0.1:4500`; HTTPS `4502` opens on demand for paired phones and tablets, or browsers signed in with the web password; those count as your own devices.
- Cross-site requests, spoofed Host headers and `Origin: null` are rejected; unpaired devices get no data; pages cannot be framed by other sites.

## 6. Development

- Change code in a Git worktree, verify it on the staging instance (`platform/bin/staging.mjs`), and merge back to `main` after the tests pass.
- Background processes always start through `platform/bin/catbox-run.mjs`, are recorded under their chat, and are stopped when done.
