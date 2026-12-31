# agent-keyring

[한국어](README.md) | **English**

agent-keyring is a skill that lets AI agents use the usernames, passwords and tokens needed for login automation without exposing them in the conversation.

It applies to terminals (DB connections, API calls, git authentication), browser login pages and app logins.

- **Supported operating systems**: macOS, Windows, Linux (including Termux)
- **Supported agents**: Claude Code, Codex, Gemini CLI, Antigravity

## How It Works

![How agent-keyring works: the AI agent reads only item information, and secret values go directly from the OS store to the automation command](images/how-it-works-en.svg)

The diagram shows how the request "List my repositories on GitHub" is handled. Blue lines show the path of item information; orange lines show the path of secret values.

- **Storage**: secret values stored in the OS store (macOS Keychain, Windows Credential Manager, Linux Secret Service)
- **Lookup**: the AI reads only each item's name, username, website and notes
- **Delivery**: secret values passed as environment variables only to the single command that handles the input, never through the AI agent or the conversation
- **Priority**: default authentication methods such as logged-in sessions, SSO, `gh auth` and SSH keys used first; the keyring is used when they do not log in

## Installation

### Claude Code

```
/plugin marketplace add agent-place/marketplace
/plugin install agent-keyring@agent-place
```

### Codex

```
codex plugin marketplace add agent-place/marketplace
```

Start Codex and install agent-keyring from the `/plugins` menu.

### Gemini CLI

```
gemini skills install https://github.com/agent-place/marketplace.git --path plugins/agent-keyring/skills/agent-keyring
```

### Antigravity

```
git clone https://github.com/agent-place/marketplace.git
agy plugin install marketplace/plugins/agent-keyring
```

### Other agents

Copy the repository's `plugins/agent-keyring/skills/agent-keyring` folder into the agent's skill folder (e.g. `~/.agents/skills/`).

For agents that do not support skill folders, add the following sentence to the instruction file (AGENTS.md, etc.).

```
When login credentials or secret values are needed, read and follow <skill folder>/SKILL.md.
```

Linux also needs node 18 or later ([Linux guide](manual/linux.en.md)).

## Basic Features

Every feature is used by asking the agent in conversation.

### Login automation

Ask for the task you want done, and the agent finds and uses the item it needs.

- "List my repositories on GitHub"
- "List the tables in the dev DB"
- "Log in to the company portal"

### Saving items

Asking "Save my GitHub token to the keyring" opens an input window. The user types the secret value into the input window, not into the conversation.

Items do not need to be saved in advance. If an item needed during a task is missing, the agent opens the input window and continues the task once the item is saved.

<img src="images/save-macos-en.png" width="452" alt="macOS Save to Keyring window: Title, Username, Password, Website and Notes fields with Cancel and Save buttons">

The screenshot shows macOS; Windows has the same layout. On Linux, the input window is shown as a terminal screen.

To move secrets written in plaintext in `.env`, `.netrc`, `.pgpass` and similar files, ask "Move the .env secrets to the keyring".

### Managing items

| Example request | Action |
|---|---|
| "Show the keyring list" | Shows the name, username, website and notes (passwords are not shown) |
| "Edit the GITHUB notes" | Opens the input window again |
| "Rename GITHUB to GITHUB_WORK" | Changes only the name |
| "Delete GITHUB" | Deletes the item after the user's confirmation |
| "Copy the GITHUB password" | Puts the password on the clipboard without showing it in the conversation, and clears it after 30 seconds |

Input fields, choosing the fields passed to a command and running directly in a terminal are described in [Usage Details](manual/usage.en.md).

### Sync (optional)

Ask "Set up the keyring" and connect sync in the setup window. Once connected, later syncs run automatically.

- **Bitwarden**: two-way sync of items across PCs and phones
- **Sync folder**: items exchanged through encrypted files with internal-network PCs that have no internet access

How to connect and how conflicts are handled are described in [Sync](manual/sync.en.md).

### Lock (optional)

Ask "Turn on the keyring lock" and set it up on the Lock tab of the setup window. With the lock on, the keyring locks after the configured time, and secret values can be used only after approval while it is locked.

- **macOS**: unlock with Touch ID ([macOS guide](manual/macos.en.md))
- **Windows**: unlock with Windows Hello or a keyring PIN ([Windows guide](manual/windows.en.md#lock))
- **Linux**: unlock with a numeric PIN ([Linux guide](manual/linux.en.md#pin-lock))

On macOS and Linux, the keyring can also be unlocked with fingerprint approval on a phone.

## Support by Operating System

| Item | macOS | Windows | Linux |
|---|---|---|---|
| Store | Keychain | Credential Manager | Secret Service or encrypted file |
| Input window | Window | Window | Terminal screen |
| Saving, managing, copy to clipboard, importing plaintext files | Supported | Supported | Supported (copy to clipboard needs a tool installed) |
| Bitwarden and folder sync | Supported | Supported | Supported |
| Lock | Touch ID | Windows Hello or PIN | PIN |
| Phone fingerprint approval | Supported | Not supported | Supported |
| Additional installation | None | None | node 18 or later |
| Details | [macOS](manual/macos.en.md) | [Windows](manual/windows.en.md) | [Linux](manual/linux.en.md) |

## Updates

| Installed with | How to update |
|---|---|
| Claude Code | When the user agrees to the new-version notice, the agent updates the plugin, and the update takes effect after restarting Claude Code<br>If it cannot update automatically, refresh agent-place under Marketplaces in the `/plugin` menu, then update agent-keyring |
| Codex | Run `codex plugin marketplace upgrade agent-place`, then update from `/plugins` |
| Antigravity | Run `git pull` in the cloned repository, then run `agy plugin install` again |
| Gemini CLI, other agents | Ask the agent "Update the keyring skill"<br>The previous version is backed up outside the skill folder |

New versions are checked once a week when the keyring list is queried. To check immediately, ask "Check for keyring updates".

Saved items and settings are kept after updating.

## Uninstalling

Please ask the agent "키링 삭제해줘" (uninstall the keyring) instead of removing the plugin directly. If the plugin is removed with the lock on, saved values stay as ciphertext.

The agent turns the lock off, disconnects git and then removes the plugin. Saved items are kept ([Uninstalling the keyring](manual/usage.en.md#uninstalling-the-keyring)).

## Security Notes

- Not printing values and sending them only to the host in the Website field are instructions in the skill and are not technically enforced
- While the OS store is unlocked, programs running with the same user's privileges can read items
- Values passed to a command can be read by that command and its child processes, so tokens must be given only the minimum permissions needed
- The OS store of a PC connected to Bitwarden becomes a means of access to the whole Bitwarden vault

The full description is in [Security and Limitations](manual/security.en.md).

## Detailed Documents

| Document | Contents |
|---|---|
| [Usage Details](manual/usage.en.md) | Input fields, window language, importing plaintext files, copy to clipboard, choosing fields to pass, running directly in a terminal |
| [Sync](manual/sync.en.md) | Connecting, rules, disconnecting and limits of Bitwarden and the sync folder |
| [macOS](manual/macos.en.md) | Touch ID lock, menu bar, temporary lock, lock-exempt items, phone approval, moving to a new Mac |
| [Windows](manual/windows.en.md) | Lock (Windows Hello, PIN), how to run, limitations |
| [Linux](manual/linux.en.md) | Requirements, where input windows appear, PIN lock, Termux |
| [Security and Limitations](manual/security.en.md) | Scope of protection and limitations |
| [Troubleshooting](manual/troubleshooting.en.md) | Actions by symptom |
| [Changelog](manual/changelog.en.md) | Main changes by version |
