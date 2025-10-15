<!-- efc73247-6c56-4e75-8bbf-a574fc81b65a b83d8a10-eb22-44a9-b608-cfc719e85a82 -->
# Slack bot on Windows calling cursor-agent in WSL (Socket Mode)

## Overview

- Run a Node.js Slack bot on Windows (no public URL) using Socket Mode.
- Execute `cursor-agent -p` inside WSL Ubuntu via `wsl -d <WSL_DISTRO> bash -lc ...`.
- Configure the Windows working folder in `.env` and convert it to the WSL path at runtime (e.g., `C:\Work\Proj` → `/mnt/c/Work/Proj`).

## Prerequisites

- Windows 10/11 with WSL and an `Ubuntu` distro installed (keep `docker-desktop` as default; we call `-d Ubuntu` via env var).
- `cursor-agent` installed in Ubuntu and available on PATH.
- Slack App created, installed to your workspace, and tokens ready:
  - `SLACK_APP_TOKEN` (xapp-..., scope: connections:write)
  - `SLACK_BOT_TOKEN` (xoxb-...)

## Slack app configuration (Socket Mode)

- Enable Socket Mode and copy the App Token (xapp-...).
- Bot scopes: `app_mentions:read`, `chat:write`, `im:history`. (Optional: `channels:history` if you want mentions in public channels.)
- Subscribe to events:
  - `app_mention`
  - `message.im` (direct messages)

## Files to create (Windows side)

- `C:\Fun\SlackCursorHelper\package.json`
- `C:\Fun\SlackCursorHelper\.env`
- `C:\Fun\SlackCursorHelper\index.js`

## Path config and quick checks

- Add to `.env`:
```
SLACK_BOT_TOKEN=xoxb-...
SLACK_APP_TOKEN=xapp-...
WORK_DIR_WIN=C:\Fun\SlackCursorHelper   # your Windows workspace folder
# Optional overrides
WSL_DISTRO=Ubuntu                        # WSL distro to target
CURSOR_AGENT_CMD=cursor-agent            # override if needed
WORK_DIR_WSL=                            # if set, use directly instead of converting
```

- Windows path maps to WSL: example `C:\Fun\SlackCursorHelper` → `/mnt/c/Fun/SlackCursorHelper`.
- Quick test from PowerShell (replace with your computed WSL path if you prefer an explicit check):
```bash
wsl -d Ubuntu bash -lc "cd /mnt/c/Fun/SlackCursorHelper && pwd && which cursor-agent && cursor-agent --help | head -n 1"
```


## Node app (JavaScript, Socket Mode)

- Dependencies: `@slack/bolt`, `dotenv`.
- Load `.env`, compute WSL working dir from `WORK_DIR_WIN` if `WORK_DIR_WSL` is empty.
- Instantiate Bolt App in Socket Mode and listen for `app_mention` and DM messages.
- On question:

1) Base64-encode the user text in Node (avoids quoting issues).

2) Run inside WSL with working dir = computed WSL path:

```bash
wsl -d $WSL_DISTRO bash -lc 'cd <WSL_WORK_DIR> && PROMPT=$(echo <BASE64> | base64 -d); ${CURSOR_AGENT_CMD:-cursor-agent} -p "$PROMPT"'
```

3) Capture stdout/stderr and post the result back in Slack (threaded reply).

4) Chunk long outputs to fit Slack limits and add a timeout.

### Minimal path conversion helper (Node)

```javascript
function windowsPathToWsl(winPath) {
  if (!winPath) return '';
  // Handle e.g. C:\Work\Proj → /mnt/c/Work/Proj
  const driveMatch = winPath.match(/^[A-Za-z]:/);
  if (!driveMatch) return winPath.replace(/\\/g, '/');
  const drive = driveMatch[0][0].toLowerCase();
  const withoutDrive = winPath.slice(2).replace(/\\/g, '/');
  return `/mnt/${drive}${withoutDrive.startsWith('/') ? '' : '/'}${withoutDrive}`;
}
```

## Run

```bash
cd C:\Fun\SlackCursorHelper
npm init -y
npm i @slack/bolt dotenv
node index.js
```

## Usage

- In Slack, DM the bot or mention it in a channel: “@YourBot analyze X”.
- The bot executes `cursor-agent -p "..."` in WSL (`-d ${WSL_DISTRO}`) from your computed WSL working directory and replies with the output.

## Notes & options

- You can set `WORK_DIR_WSL` directly to skip conversion.
- Drive letters other than `C:` are supported (`D:` → `/mnt/d/...`).
- If later `cursor-agent` needs more flags for FS access, we’ll add them while keeping the working dir set to the computed path.
- Add a timeout (e.g., 4–5 minutes) and friendly error messages.

### To-dos

- [ ] Verify WSL Ubuntu access and cursor-agent availability from Windows
- [ ] Initialize Node project and add dependencies (@slack/bolt, dotenv)
- [ ] Create .env with SLACK_BOT_TOKEN and SLACK_APP_TOKEN
- [ ] Create Bolt Socket Mode app in index.js
- [ ] Implement WSL exec bridge that runs cursor-agent with base64 prompt
- [ ] Add handlers for app_mention and DM to forward questions
- [ ] Implement chunking for long outputs, timeouts, and error handling
- [ ] Configure Slack app scopes and event subscriptions