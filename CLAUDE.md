# PiClawd

Stripped-down fork of **openclawd-refined** tailored for the **Raspberry Pi 5 8GB** as an always-on **Sentinel / Orchestrator / COO**.

## What it does

- Listens on Telegram 24/7 (~3W power draw)
- Holds persistent SQLite memory of all your projects
- Handles local tasks via Claude Code OAuth (Pro subscription — no API key needed)
- Wakes the ThinkStation via Wake-on-LAN for heavy tasks
- Hands off task briefs (with memory context) to full OpenClawd
- Syncs memory bidirectionally with ThinkStation when it's online

## Quick start (on the Pi)

```bash
# 1. Clone / copy this folder to the Pi
# 2. Install the host bridge as a systemd service
sudo cp bridge/bridge.service /etc/systemd/system/piclawd-bridge.service
# Edit User= and path in the service file to match your Pi user/path
sudo systemctl enable --now piclawd-bridge

# 3. Configure environment
cp .env.example .env
# Edit .env with your Telegram token, ThinkStation MAC/IP, secrets

# 4. Build and start the Docker container
docker compose build
docker compose up -d

# 5. Check logs
docker logs -f piclawd
```

## Architecture

```
You (Telegram)
      │
      ▼
PiClawd (Docker, Pi 5)
├── Escalation classifier (local vs ThinkStation)
├── Memory store (SQLite — always local, syncs to ThinkStation)
├── WoL client → Host Bridge (systemd, outside Docker)
│                 └── UDP magic packet → ThinkStation
└── Task handoff → ThinkStation OpenClawd (via Tailscale)
                    └── Replies directly to your Telegram chat
```

## Environment variables

See `.env.example` for all required vars. Key ones:

| Var | Description |
|---|---|
| `TELEGRAM_BOT_TOKEN` | From @BotFather |
| `TELEGRAM_ALLOWED_USER_IDS` | Comma-separated Telegram user IDs |
| `THINKSTATION_MAC` | MAC for WoL |
| `THINKSTATION_IP` | Local IP for status ping |
| `THINKSTATION_URL` | OpenClawd URL (use Tailscale IP) |
| `MEMORY_SYNC_SECRET` | Shared secret for memory sync API |

## Telegram commands

| Command | Action |
|---|---|
| `/status` | ThinkStation online/offline status |
| `/wake` | Manually fire Wake-on-LAN |
| `/sync` | Force memory sync with ThinkStation |
| `/help` | Show commands |

## Provider policy

**OpenClawd uses Claude Code OAuth exclusively — never Anthropic API keys.**
The `anthropic-oauth` provider (Claude Code CLI + `~/.claude/.credentials.json`) is the only intended inference path. `ANTHROPIC_API_KEY` must not be set. Gemini/GLM/Ollama may exist in the chain as fallbacks for embeddings or non-chat tasks, but all user-facing chat goes through OAuth.

## What's removed vs full OpenClawd

- ❌ Browser automation (Playwright) — ThinkStation only
- ❌ Docker sandbox — not needed at Pi scope
- ❌ GLM claude-runner subprocess — ThinkStation only
- ❌ TTS / Voice — not yet (Tier 2 addition later)
- ❌ Slack / Discord — ThinkStation only for now
- ❌ Skills CLI — storage/types kept, CLI removed
