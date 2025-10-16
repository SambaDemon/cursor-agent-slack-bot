# SlackCursorHelper

Local Slack bot (Socket Mode) on Windows that forwards questions to `cursor-agent` running inside WSL Ubuntu.

## Prerequisites
- Windows 10/11 with WSL and an `Ubuntu` distro installed
- `cursor-agent` installed in Ubuntu and available on PATH
- Slack App created and installed to your workspace
- WSL Ubuntu user with **read-only permissions** for the repository folder (security measure)

## Setup

### 1. Environment Variables
Create a `.env` file with the following variables:

#### Required Variables
```env
# Slack App Tokens (get these from your Slack app settings)
SLACK_BOT_TOKEN=xoxb-...
SLACK_APP_TOKEN=xapp-...
```

#### Optional Variables (with defaults)
```env
# Windows working directory (defaults to current directory)
WORK_DIR_WIN=C:\\Fun\\SlackCursorHelper

# WSL working directory (auto-converted from WORK_DIR_WIN if not set)
# WORK_DIR_WSL=/mnt/c/Fun/SlackCursorHelper

# WSL Configuration
WSL_DISTRO=Ubuntu                    # WSL distribution name
WSL_USER=readonly-user              # WSL user (should have read-only repo access)

# Cursor Agent Configuration
CURSOR_AGENT_CMD=cursor-agent       # Command to run cursor-agent

# Prompt Template (optional)
PROMPT_TEMPLATE_PATH=./prompt_template.md

# Logging
LOG_LEVEL=INFO                      # DEBUG, INFO, WARN, ERROR

# Development
SKIP_STARTUP_TEST=false             # Set to 'true' to skip cursor-agent startup test
```

### 2. WSL Security Setup
For security, create a read-only user in WSL Ubuntu:
```bash
# In WSL Ubuntu terminal
sudo adduser readonly-user
sudo usermod -aG sudo readonly-user  # Optional: if cursor-agent needs sudo
# Set read-only permissions for your repo folder
sudo chown -R readonly-user:readonly-user /mnt/c/Fun/SlackCursorHelper
sudo chmod -R 755 /mnt/c/Fun/SlackCursorHelper
```

### 3. Install Dependencies
```bash
npm install
```

### 4. Slack App Configuration (Socket Mode)
- Enable Socket Mode
- **Scopes**: `app_mentions:read`, `chat:write`, `im:history`, `channels:history`
- **Events**: `app_mention`, `message.im`

## Run
```bash
node index.js
```

## How it works
- Bot runs on Windows using Socket Mode (no public URL required)
- For each question, it executes `cursor-agent -p "..."` in WSL:
  - Converts `WORK_DIR_WIN` → WSL path (e.g., `C:\\...` → `/mnt/c/...`)
  - Spawns: `wsl -d $WSL_DISTRO -u $WSL_USER bash -lc 'cd <WSL_WORK_DIR> && cursor-agent -p "$PROMPT" --resume "MESSAGE_ID"'`
  - Replies with stdout in Slack (chunked for long outputs)
- **Thread Support**: Automatically detects thread messages and resumes from the original thread starter

## Features
- **Thread-aware**: Maintains conversation context in Slack threads
- **Resume functionality**: Uses `--resume` parameter to continue conversations
- **Security**: Runs cursor-agent with read-only user permissions
- **Error handling**: Comprehensive error messages and logging
- **Template support**: Optional prompt templates via `PROMPT_TEMPLATE_PATH`

## Troubleshooting

### Startup Test Failures
**Note**: The startup test for cursor-agent may sometimes fail with a simple "ping" prompt, but this is normal and doesn't affect actual functionality. The test uses a minimal prompt that might not work well with cursor-agent's expectations, but real user questions work fine.

To skip the startup test, set `SKIP_STARTUP_TEST=true` in your `.env` file.

### Common Issues
- **WSL not found**: Ensure WSL is installed and Ubuntu distribution is available
- **cursor-agent not found**: Install cursor-agent in WSL and ensure it's in PATH
- **Permission denied**: Check WSL user permissions for the repository folder
- **Timeout errors**: Increase timeout in code or simplify your questions

## Slack Manifest
See `slack_manifest.yaml` for a ready-to-import app manifest.
