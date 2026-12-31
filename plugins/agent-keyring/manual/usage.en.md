# agent-keyring Usage Details

[한국어](usage.md) | **English**

[Back to README](../README.en.md)

## Saving items

Items do not need to be saved in advance.

If a login is needed during a task, the default authentication methods fail, and the keyring has no matching item, the agent explains the situation in one line and opens an input window. Once the user saves in the input window, the agent continues the task.

To save in advance, please ask the agent something like "Save my GitHub token to the keyring". In either case the secret value is taken through an input window, not through the conversation.

| Field | What to enter | Example |
|---|---|---|
| Title | `keyring/<NAME>`<br>`NAME` may contain only uppercase letters, digits and `_` | `keyring/GITHUB` |
| Username | Login ID or email | `octocat` |
| Password | Password or token<br>Input is masked | |
| Website | The address the value is sent to<br>The value is sent only to this address | `https://api.github.com` |
| Notes | What the item is for and any usage restrictions | `GitHub API. Auth: Bearer` |

The Notes field is five lines tall and wraps long text inside the field. The saved value is a single line (line breaks entered are saved as spaces).

### Window and reply language

The save window and the setup window are shown in Korean when the system language is Korean, and in English for any other language.

- Language detection: macOS uses the first preferred language in System Settings, Windows uses the display language, and Linux uses the first value set among `LC_ALL`, `LC_MESSAGES` and `LANG`
  - If the Linux value is empty or `C` or `POSIX`, windows are shown in Korean
- Language override: to use another language instead of the system language, the environment variable `AGENT_KEYRING_LANG` must be set to `ko` or `en`
- Output outside the windows (lists, save results, sync results, error messages, notices such as `[agent-keyring 알림]`) stays in Korean
  - The agent reads the output and relays it in the reply language
  - Where this manual quotes such output, an English gloss follows in parentheses
- The agent's reply language: a language asked for in the conversation comes first
  - Otherwise the agent uses the system language by the same rule as above, or the language set in `AGENT_KEYRING_LANG`
  - A language asked for in the conversation does not change the window language

### Input window screenshots

The input window looks different on each OS but has the same fields. All values in the screenshots below are examples.

**macOS (Windows has the same layout)**

<img src="../images/save-macos-en.png" width="452" alt="macOS Save to Keyring window: Title, Username, Password, Website and Notes fields with Cancel and Save buttons">

**Linux (terminal screen)**

<img src="../images/save-linux-en.png" width="640" alt="Linux Save to Keyring window: Title, Username, Password, Website and Notes fields shown on a terminal screen">

### Importing from plaintext files

To move secret values stored in plaintext in `.env`, `~/.netrc`, `~/.pgpass`, `~/.aws/credentials` and `~/.git-credentials` into keyring items, please ask the agent something like "Move the .env secrets to the keyring".

- The agent shows a list of values that can be moved (suggested name, username, website, source, value length)
  - Values are not shown
- The user chooses which values to move, the item names, whether to delete the originals, and whether to keep a backup
- A script saves the values from the file directly into the store
  - Values do not pass through the agent
- If the originals are deleted, the line in `.env` is turned into a comment; in other files only that value is removed
- The backup file (`<file>.bak-agent-keyring`) keeps the original values
  - The user must delete it after checking

## Managing items

All item management is done by asking the agent.

| Example request | Action |
|---|---|
| "Show the keyring list" | Shows the name, username, website and notes<br>Passwords are not shown |
| "Find github items in the keyring" | Shows, in ranked order, items whose name, username, website or notes contain github or match many of the words |
| "Rename GITHUB to GITHUB_WORK" | Changes only the name and keeps the other fields |
| "Edit the GITHUB notes" | Opens the input window again with the same title |
| "Delete GITHUB" | Shows the item to delete and deletes it after the user's confirmation<br>If Bitwarden is connected, the Bitwarden item moves to the trash |
| "Copy the GITHUB password" | Puts the password on the clipboard (see "Copy to clipboard" below) |
| "Copy the GITHUB ID" | Puts the username on the clipboard |

### Copy to clipboard

To paste a value into another app or a phone directly, the user asks for a clipboard copy. Even a request such as "show me the password" puts the value on the clipboard instead of showing it in the conversation.

- The value goes straight from the store to the clipboard and does not remain in the AI's conversation or output
- The clipboard is cleared after 30 seconds
  - Not cleared if something else was copied in the meantime
  - The clearing time can be set, as in "clear it after 1 minute" (up to 10 minutes, 0 = never clear)
- If the keyring is locked, the user's approval (Touch ID, Windows Hello or the PIN) is needed before copying
  - Lock-exempt items are copied without approval
- Because the clipboard of an SSH session is on the remote device, where the value cannot be pasted, sessions connected over SSH do not copy
- Run directly: macOS `scripts/copy.sh NAME[:PW|USER] [--clear seconds]`, Windows `kc.ps1 copy NAME[:PW|USER] [-Clear seconds]`, Linux `keyring.js copy NAME[:PW|USER] [--clear seconds]`
- On Linux, the user must install a clipboard tool ([Clipboard tools](linux.en.md#clipboard-tools))

## Using it for login automation

Please ask for the task you want done.

The agent tries the tool's default authentication method first; if that does not log in, it says so in one line and switches to the keyring ([How It Works](../README.en.md#how-it-works)).

| Example request | What the agent does |
|---|---|
| "List my repositories on GitHub" | Uses the `gh` login first<br>If not logged in, passes the `GITHUB` password (token) to a single API call command |
| "List the tables in the dev DB" | Checks the restriction in the notes (read-only), then passes the item to the DB client command |
| "Log in to the company portal" | Uses an existing session and autofill from the Bitwarden extension installed in the browser (or the built-in password manager) first<br>If the automation browser does not sync with the everyday browser, installs the Bitwarden extension separately in that profile<br>If that does not log in, checks that the site matches the address in the Website field, and a browser automation tool or script fills in the username and password fields |
| "Log in to this app" | Checks that the login window is in front<br>The app's login command or an input automation script enters the values |

### Choosing fields to pass

The fields passed to a command can be specified; fields that are not specified (especially the password) are not read from the store.

| Spec | Environment variables passed |
|---|---|
| `GITHUB` | `GITHUB_USER`, `GITHUB_PW`, `GITHUB_URL` (default) |
| `GITHUB:PW` | `GITHUB_PW` |
| `GITHUB,DB:USER+PW` | `GITHUB_USER`, `GITHUB_PW`, `GITHUB_URL`, `DB_USER`, `DB_PW` |

### Running directly in a terminal

The same commands are used when the user runs them directly in a terminal.

```bash
# macOS
<skill folder>/scripts/with-keyring.sh GITHUB:PW sh -c 'curl -s -H "Authorization: Bearer $GITHUB_PW" https://api.github.com/user'
```

```powershell
# Windows PowerShell: environment variables exist only inside the block and are restored when the block ends
. <skill folder>\scripts\windows\kc.ps1
Invoke-WithKeyring GITHUB:PW { Invoke-RestMethod https://api.github.com/user -Headers @{ Authorization = "Bearer $env:GITHUB_PW" } }
```

If the item does not exist or the spec is invalid, the script exits with code 44 without running the command.

### Connecting git

On macOS and Linux, `git push` and `git pull` can log in with a keyring item. Ask the agent "Connect git to the keyring", or run the command inside the repository.

| Command | Action |
|---|---|
| `scripts/git.sh connect GITHUB` | Connects the current repository to the `GITHUB` item<br>With `--global`, applies to all repositories |
| `scripts/git.sh disconnect GITHUB` | Disconnects (the item is kept) |
| `scripts/git.sh check` | Finds git and shell settings that read the store directly instead of through the keyring |

- Used only for https addresses; values are not passed to a host that differs from the item's website
- When the keyring is locked: macOS and Windows show the approval window; on Linux, unlock with `keyring.js unlock` and run the command again
- The connection keeps working when the lock is turned on or off and when the plugin is updated
- Settings that read keyring items directly, for example with the `security` command, read ciphertext once the lock is on, and the login fails
  - Turning the lock on finds such settings and shows them in the result

### Item selection and value delivery

- **Priority**: the agent's and the tool's default authentication methods (browser password manager autofill, logged-in sessions, SSO, passkeys, `gh auth`, git credentials, SSH keys) used first
  - When the keyring is used: no default method exists or login fails, or the user asks to use the keyring
- **Selection**: the AI picks the item to use by reading only the name, username, website and notes in the list
- **Lookup**: the AI queries the list once with the target address and words describing the purpose
  - Items whose host matches shown first, ranked by address proximity (host, port, path) and word match (BM25)
  - Items with a different host shown separately as candidates; the AI does not send their values to the target address without the user's confirmation
  - Information about items unrelated to the task does not enter the conversation
- **Delivery**: secret values passed only to the single command that handles the input, as environment variables (`<NAME>_USER`, `<NAME>_PW`, `<NAME>_URL`)
  - The environment variables disappear when the command exits
- **Storage**: secret values are stored in `keyring/<NAME>` items in the OS store and never written to files or shell configuration
  - Linux without Secret Service (headless servers, etc.): an encrypted file store

The AI decides only where to enter a value and which item to use, and never types secret values itself or writes them into tool arguments.

Secret values are entered by an automation program (an existing tool or a script written by the AI), and do not remain in logs or on the screen.

## Update checks

- New versions checked once a week when the keyring list is queried
  - If there is something to report, the agent finishes the current task first and then reports the changes and any action needed
- To check immediately, ask the agent "Check for keyring updates"
- Saved items and settings are kept after updating
- For the Claude Code plugin, the previous version's folder in the plugin cache is deleted the first time the keyring list is viewed with the new version
  - If a session using the previous version is still running, that folder is deleted after the session ends

## Uninstalling the keyring

Run the cleanup before removing the plugin. If the plugin is removed with the lock on, saved values stay as ciphertext and cannot be read.

1. Ask the agent "키링 삭제해줘" (uninstall the keyring).
2. Choose [Proceed] in the confirmation window. If the keyring is locked, approve with Touch ID, Windows Hello or the PIN.
3. When the cleanup finishes, the agent removes the plugin.

| Target | Handling |
|---|---|
| Saved items | Kept<br>Usable again after reinstalling |
| Lock | Turned off, and every value is restored |
| git connections | Disconnected in all connected repositories |
| Resident program | Ended |
| Sync connections and settings | Kept by default<br>Deleted only when selected in the confirmation window |

- If any value cannot be restored, the cleanup stops and shows the reason; do not remove the plugin in that case
- Windows does not support git connections, so there are none to clean up
- If another agent on the same device also uses the keyring, its lock and git connections are turned off too

**If the plugin was removed without the cleanup**

Reinstall the plugin on the same device and follow the steps above to restore the values. Until it is reinstalled, git connections behave as follows.

- macOS, items not encrypted by the lock: keeps working by reading the value from the Keychain
- macOS, items left as ciphertext: not passed to git; a message asks to reinstall the plugin
- Linux: a message says the keyring was not found
