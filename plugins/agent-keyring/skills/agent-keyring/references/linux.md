# Linux and Termux
<!-- Translated from linux.ko.md (source). Edit the Korean file first, then update this file. -->

Follow this document when `uname` is `Linux` (desktop Linux, headless server, Android Termux).
All commands go through one entry point, `node $D/linux/keyring.js <command>` (`$K` below). Command names, output and exit codes are the same as the macOS scripts.
Read the macOS commands in SKILL.md and the other documents through the table below.

| macOS | Linux |
|---|---|
| `osascript -l JavaScript $D/kc.js list [--site address] [--query word] [--match word] [--any]` | `$K list [--site address] [--query word] [--match word] [--any]` |
| `osascript -l JavaScript $D/kc.js get NAME user\|site\|memo` | `$K get NAME user\|site\|memo` |
| `$D/save.sh keyring/NAME user website "memo"` | `$K save keyring/NAME user website "memo"` |
| `$D/edit.sh NAME [--user U] [--site S] [--memo M]` | `$K edit NAME [--user U] [--site S] [--memo M]` |
| `$D/rename.sh OLD NEW`, `$D/delete.sh NAME` | `$K rename OLD NEW`, `$K delete NAME` |
| `$D/with-keyring.sh NAME[:field+field] command ...` | `$K with NAME[:field+field] command ...` |
| `$D/sync.sh` | `$K sync` |
| `osascript -l JavaScript $D/bw.js setup` | `$K setup` |
| `osascript -l JavaScript $D/bw.js folders`, `status`, `disconnect` | `$K bitwarden folders`, `status`, `disconnect` |
| `osascript -l JavaScript $D/bw.js folder-status`, `folder-disconnect [--remove-file]` | `$K folder status`, `folder disconnect [--remove-file]` |
| `$D/import.sh [--file file]... scan\|apply ...` | `$K import [--file file]... scan\|apply ...` |
| `$D/migrate.sh [--dry-run]` | `$K migrate [--dry-run]` |
| `$D/update.sh [--check]` | `$K update [--check]` |
| (not on macOS) | `$K unlock`, `$K lock`, `$K status` (PIN lock, "PIN lock" below) |

- Requirements: node 18 or later. Nothing else needs to be installed for Bitwarden sync or folder sync
  - Termux: `pkg install nodejs`. Debian and Ubuntu: `apt install nodejs`
  - If node is missing, give the user the install command. The AI does not install it with sudo
  - Unlocking an Argon2id account uses node's built-in Argon2 (`crypto.argon2Sync`) if available, otherwise a pure JavaScript implementation (a few seconds)
- Update notices go to the list's standard error, as on macOS. For a Claude Code plugin install, update with the `claude` CLI after the user agrees; other plugin installs only show instructions without changing files
- The Linux version used only the `keyring/` prefix from the start, so `migrate` always reports `옮길 예전 접두어 항목 없음` (no items with old prefixes to move)

## Store
- If Secret Service (GNOME Keyring, KWallet, etc., the `secret-tool` command) is available, items are stored there. If not (servers, Termux), an encrypted file store is used
  - File store: `~/.local/share/agent-keyring/store.enc` (AES-256-GCM), key `~/.config/agent-keyring/store.key` (mode 600)
  - The file store can be read with the same user permissions as the key file. It only hides values from other users, backups and copies. Tell the user this once on first use
- If saving to Secret Service fails with "Object does not exist" or because it is locked (an SSH session without a desktop login, etc.), tell the user to open the keyring on the desktop. If that PC is always used without a screen, guide the user to change `linux.store` in the config file to `file` (items already saved are not moved)
- The store chosen first is written to the config file (`linux.store` in `~/.config/agent-keyring/config.json`) and kept. `$K store` shows the store in use

## Input windows (save, setup, folder selection)
- The input windows are terminal screens (TUI). Values go from the window straight into the store and never reach the AI. The output is only the saved fields and the password length
- The window opens in a terminal the user can see. Order: the terminal (TTY) that ran the command → tmux popup or new window → new Termux session → desktop terminal app
  - Give a generous timeout (300000). Cancelling gives exit code 1
- If there is no terminal to open (the agent runs in a headless shell), it returns exit code 3 and a `직접 실행:` (run it yourself) command. Tell the user to run that command in their own terminal, and continue when they say it is done
  - If the agent runs inside tmux, the input window opens in the same tmux (recommended)
  - To open a new session in Termux, `allow-external-apps = true` is required in `~/.termux/termux.properties`. Without it, give the command to run directly as above
- Controls: Tab and Shift+Tab next and previous field, Enter next field (saves on the last field), Ctrl+S save, Esc cancel. A paste goes in as one block

## Sync
- Rules and output follow `references/sync.md`, and setup follows `references/setup.md`. It syncs together with macOS and Windows PCs through the same Bitwarden account and the same sync folder files (all three OSes use the same `.keyring` format)
- The working store is the Secret Service or encrypted file from "Store" above. "바탕 저장소" (backing store) in sync output means this store
- To unlock again (tests, automation), `$K bitwarden unlock` can take the master password from standard input. Use it only when the user types it in the shell directly; the AI never takes the master password and passes it on

## PIN lock
An optional feature that locks saved passwords with a PIN. It is off by default; if not turned on, the output and behavior of every command are as above.
When on, item passwords are encrypted (`ks1:`) with a master key created per device, and a background process keeps the master key in memory only after the PIN is entered. Username, website and memo are not encrypted.

- Turn on, change settings, turn off: the Lock tab of `$K setup`. When the user says "키링 잠금 켜줘" (turn on keyring lock), open the setup screen and tell them to move to the Lock tab with ←/→ on the tab header row
  - The PIN and times are taken only in that window. Never take them from the conversation, command arguments or environment variables
  - When the lock is not in use: `PIN`, `PIN 확인` (Confirm PIN). When in use: `현재 PIN` (Current PIN, required), `새 PIN` (New PIN), `새 PIN 확인` (Confirm new PIN) (only when changing)
  - Time fields: `마지막 사용 후` (After last use; days, hours, minutes; if all empty, no idle-time lock), `최대 유지` (Unlocked at most; days, hours, minutes; if all empty, 30 days). Each total is 30 days or less. When turning it on, fill at least one time field
  - `[끄기]` (Turn off): returns all values to plaintext and turns the lock off. Works only while unlocked
- Commands

  | Command | Action |
  |---|---|
  | `$K unlock` | Opens the PIN screen (same order as the input windows, timeout 300000). If the PIN is correct, it starts the background process and prints `잠금을 해제했습니다` (unlocked). If the lock is not in use, `잠금을 쓰지 않습니다` (lock not in use); if already open, `이미 잠금을 해제했습니다` (already unlocked) (all exit code 0). Cancel 1, no terminal to open 3 (`직접 실행:` command). The PIN is never taken from arguments, environment variables or standard input |
  | `$K lock` | Locks now (ends the background process). `잠갔습니다` (locked) or `이미 잠겨 있습니다` (already locked) |
  | `$K status` | `잠금: 사용 안 함` (lock: not in use), `잠금: 잠김 (keyring.js unlock)` (lock: locked), `잠금: 열림, ... 최대 YYYY-MM-DD HH:MM까지` (lock: open, ... until YYYY-MM-DD HH:MM at most). When open, the 5 most recent requests, and `N시간 뒤 잠김` (locks in N hours) if it locks within 1 day. Whether Android Keystore is used. A warning line if `kernel.yama.ptrace_scope` is 0 |

- While locked
  - `list` and `get NAME user|site|memo` work as usual
  - Commands that must read or encrypt a value (`with`, `edit`, `rename`, etc.) end with exit code 6 and standard error `키링이 잠겨 있습니다. keyring.js unlock 으로 PIN 을 입력하십시오.` (the keyring is locked; enter the PIN with keyring.js unlock). The save window opens, but shows the same message inside the window on `[저장]` (Save)
  - `sync` ends with the line `실패: 바탕 저장소 항목 목록을 읽지 못해 동기화하지 않았습니다 (키링이 잠겨 있습니다. ...)` (failed: could not read the backing store item list, not synced) and exit code 1. `delete` deletes, and only the automatic sync that follows leaves the same `실패:` line
  - The automatic pull started by a list or by a lookup that found nothing does not run. If sync (Bitwarden, sync folder) is connected and automatic sync is not turned off, one line `잠겨 있어 동기화를 건너뜀` (skipped sync because locked) is left on standard error. Without a sync connection, this line does not appear
  - Unlocking does not pull again automatically. If there is something to pull, run `$K sync`
- Handle exit code 6 by the rule in the "Use" section of SKILL.md (tell the user, open the PIN screen with `$K unlock`, then run the same command once more). The same applies when a `sync` the user asked for ends with the `실패:` line above. For the `실패:` line from automatic sync, reconcile with `$K sync` after unlocking
- If `N시간 뒤 잠김` appears on the list's standard error, tell the user after finishing the current task (the maximum unlock time is running out and the PIN must be entered again)
  - `list` adds this line when it lists normally while unlocked and less than 1 day of the maximum unlock time remains. It does not appear while locked. `status` also shows this line only while unlocked
- PIN rules: digits only. 4 or more digits with Android Keystore, otherwise 8 or more. After 10 wrong attempts in a row, a 60-second wait is required, and each further wrong attempt doubles the wait up to 3600 seconds. Wrong current PINs on the Lock tab count too
- Termux: if the Termux:API app and `pkg install termux-api` are present, the Android Keystore signature is used together with the PIN to protect the master key (PIN of 4 or more digits). If not, the Lock tab shows a line recommending installation, and the PIN must be 8 or more digits. Regular Linux uses only the PIN
- Jobs without a terminal, such as cron, do not ask for the PIN and end with exit code 6. The background process survives closing the SSH connection. Restarting the device locks the keyring
- If Android kills background processes (battery optimization, etc.), the background process ends too and the keyring locks. If automation jobs run in Termux, recommend `termux-wake-lock` and excluding Termux from battery optimization (not verified on a real Termux device)
- If the PIN is forgotten, values saved on this device cannot be decrypted. Items synced through Bitwarden or a sync folder remain in Bitwarden and on other devices
