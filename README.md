# SlackCursorHelper

Local Slack bot (Socket Mode) on Windows that forwards questions to `cursor-agent` running inside WSL Ubuntu.

## Prerequisites
- Windows 10/11 with WSL and an `Ubuntu` distro installed
- `cursor-agent` installed in Ubuntu and available on PATH
- Slack App created and installed to your workspace

## Setup
1. Copy `.env` and fill tokens and paths:
```
SLACK_BOT_TOKEN=xoxb-...
SLACK_APP_TOKEN=xapp-...
WORK_DIR_WIN=C:\\Fun\\SlackCursorHelper
WSL_DISTRO=Ubuntu
CURSOR_AGENT_CMD=cursor-agent
# WORK_DIR_WSL=/mnt/c/Fun/SlackCursorHelper
```
2. Install deps:
```
npm i
```
3. Slack app (Socket Mode):
- Enable Socket Mode
- Scopes: `app_mentions:read`, `chat:write`, `im:history` (optional `channels:history`)
- Events: `app_mention`, `message.im`

## Run
```
node index.js
```

## How it works
- Bot runs on Windows using Socket Mode (no public URL)
- For each question, it executes `cursor-agent -p "..."` in WSL:
  - Converts `WORK_DIR_WIN` → WSL path (e.g., `C:\\...` → `/mnt/c/...`)
  - Spawns: `wsl -d $WSL_DISTRO bash -lc 'cd <WSL_WORK_DIR> && cursor-agent -p "$PROMPT"'`
  - Replies with stdout in Slack (chunked for long outputs)

## Slack manifest
See `slack_manifest.yaml` for a ready-to-import app manifest.
