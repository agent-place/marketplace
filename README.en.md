# agent-place marketplace

[한국어](README.md) | **English**

A collection of general-purpose skills for AI agents (Claude Code, Codex, Gemini CLI, Antigravity).
Each skill ships as its own plugin, so agents that support plugin installs can install only the skills they need.

## Installation

### Claude Code

Add the marketplace once, then install the plugin for the skill you want.

```
/plugin marketplace add agent-place/marketplace
/plugin install agent-keyring@agent-place
```

Updates come from Marketplaces in the `/plugin` menu.

### Codex

```
codex plugin marketplace add agent-place/marketplace
```

Start Codex and install from the `/plugins` menu.
To update, run `codex plugin marketplace upgrade agent-place`, then update from `/plugins`.

### Gemini CLI, Antigravity and other agents

These agents cannot add a whole marketplace at once, so each skill is installed on its own. See the installation section of each skill's README in the list below.

## Skills

| Skill | Description | Platforms |
|---|---|---|
| [agent-keyring](plugins/agent-keyring/README.en.md) · [Install](plugins/agent-keyring/README.en.md#2-installation) | Lets an AI agent use usernames, passwords and tokens for login automation (terminal, browser, apps) without exposing them in the conversation. Values stay in the OS store (Keychain, Credential Manager, Secret Service) and are passed only to the single command that consumes them. Includes an entry window for saving, Bitwarden sync (PCs and phones), encrypted folder sync for internal PCs, Touch ID / PIN lock with phone fingerprint unlock, and `.env` import | macOS, Windows, Linux (including Termux) |
