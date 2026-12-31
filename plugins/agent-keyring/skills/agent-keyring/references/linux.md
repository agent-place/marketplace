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
| `$D/copy.sh NAME[:PW\|USER] [--clear SECONDS]` | `$K copy NAME[:PW\|USER] [--clear SECONDS]` (needs a clipboard tool, SKILL.md "Copy to clipboard") |
| `$D/sync.sh` | `$K sync` |
| `osascript -l JavaScript $D/bw.js setup` | `$K setup` |
| `osascript -l JavaScript $D/bw.js folders`, `status`, `disconnect` | `$K bitwarden folders`, `status`, `disconnect` |
| `osascript -l JavaScript $D/bw.js folder-status`, `folder-disconnect [--remove-file]` | `$K folder status`, `folder disconnect [--remove-file]` |
| `$D/import.sh [--file file]... scan\|apply ...` | `$K import [--file file]... scan\|apply ...` |
| `$D/migrate.sh [--dry-run]` | `$K migrate [--dry-run]` |
| `$D/update.sh [--check]` | `$K update [--check]` |
| `osascript -l JavaScript $D/bw.js uninstall` | `$K uninstall` (cleanup before removing the plugin, `references/maintenance.md`) |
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
  - At the top of the Lock tab is the `잠금 사용  [ ] 사용` (Use lock) toggle (Space toggles it). It starts in the current state. While off, the PIN and time fields and the note lines are hidden. Turning it on fills the recommended values (15 minutes after last use, 4 hours at most) when all time fields are empty. The toggle takes effect only on [저장] (Save)
  - The PIN and times are taken only in that window. Never take them from the conversation, command arguments or environment variables
  - When the lock is not in use: `PIN`, `PIN 확인` (Confirm PIN). When in use: `현재 PIN` (Current PIN, required), `새 PIN` (New PIN), `새 PIN 확인` (Confirm new PIN) (only when changing)
  - Time fields: `마지막 사용 후` (After last use; days, hours, minutes; if all empty, no idle-time lock), `최대 유지` (Unlocked at most; days, hours, minutes; if all empty, 30 days). Each total is 30 days or less. When turning it on, fill at least one time field
  - Turning the lock off: turn the toggle off and press [저장] (Save). After a confirmation screen, all values return to plaintext and the lock is turned off. The phone approval registration is removed too. With the lock not in use, saving with the toggle off changes nothing (`잠금을 사용하지 않습니다(바꾼 것 없음)`, lock not in use (nothing changed)). Works only while unlocked (while locked, the window shows the locked message and changes nothing)
  - `잠금 제외` (Lock exempt) [선택...] (Choose...) (Enter): the lock-exempt item picker. See "Lock-exempt items" below
  - `[PIN 분실]` (Forgot PIN): shown while the lock is in use (open or locked). Runs the reset in "Lost PIN" below after a confirmation screen
  - Phone approval status line: `폰 승인: 등록됨 (패스키 XXXXXXXX)` (phone approval: registered (passkey XXXXXXXX); `Phone approval: registered (passkey XXXXXXXX)` on an English OS) or `폰 승인: 등록 안 됨 · 저장하면 등록 화면이 이어집니다` (phone approval: not registered · saving opens the registration screen next; English OS: `Phone approval: not registered · Save opens the registration screen next`). There is no separate phone approval field. If not registered, the registration screen follows [저장] (Save) (see "Phone approval" below)
  - At the bottom of the Lock tab is the line `PIN 을 잃으면 동기화하지 않은 항목은 복구할 수 없습니다.` (if you lose the PIN, items never synced cannot be recovered). On Termux, a line recommending `termux-wake-lock` and battery-optimization exclusion is shown too
- Commands

  | Command | Action |
  |---|---|
  | `$K unlock` | Opens the PIN screen (same order as the input windows, timeout 300000). If the PIN is correct, it starts the background process and prints `잠금을 해제했습니다` (unlocked). If sync is connected, one pull starts in the background ("Pull after unlocking" below). If the lock is not in use, `잠금을 쓰지 않습니다` (lock not in use); if already open, `이미 잠금을 해제했습니다` (already unlocked) (all exit code 0). Cancel 1, no terminal to open 3 (`직접 실행:` command). The PIN is never taken from arguments, environment variables or standard input |
  | `$K unlock --phone` | Prints a phone approval link and exits right away (exit code 0). The result comes from `$K phone wait`. Do not run `phone wait` in the foreground in the response that passes the link (run it in the background, or after ending the response; see Use in SKILL). If phone approval is not registered, a registration hint and exit code 3 |
  | `$K phone add [--replace] [--page URL]` | Registers phone approval: the PIN screen, then the registration screen (QR code and link). Without a terminal, it opens in a terminal the user can see, like setup (tmux, Termux or a desktop window) (timeout 600000, including the PIN entry time). Registered 0, [Later], rejected, timed out or cancelled 6, already registered 3, an SSH command without a terminal or no terminal to open 1 |
  | `$K phone remove` | Removes the phone approval registration (including `KS_PHONE_KEY`). It is removed without authentication (it does not lower security) |
  | `$K phone wait [seconds]` | Waits for the result of the last phone request (unlock or registration). 0 success, 6 rejected or timed out (reason on standard error), 1 no pending request. Without seconds, 310 |
  | `$K lock` | Locks now (ends the background process). `잠갔습니다` (locked) or `이미 잠겨 있습니다` (already locked). If the lock is not in use, `잠금을 쓰지 않습니다` (lock not in use) (exit code 0). Linux has no temporary lock (use block) like macOS, so when "키링 잠가줘" (lock the keyring) prints this line, tell the user to turn on [잠금 사용] (Use lock) on the setup Lock tab and set a PIN |
  | `$K status` | `잠금: 사용 안 함` (lock: not in use), `잠금: 잠김 (keyring.js unlock)` (lock: locked), `잠금: 열림, ... 최대 YYYY-MM-DD HH:MM까지` (lock: open, ... until YYYY-MM-DD HH:MM at most). When locked, the last exit reason `마지막 잠김: <원인> (YYYY-MM-DD HH:MM)` (last locked: reason (time)). When open, the 5 most recent requests, and `N시간 뒤 잠김` (locks in N hours) if it locks within 1 day. With lock-exempt items, `잠금 제외: N개 (A, B)` (lock exempt: N (A, B)). Whether Android Keystore is used. Phone approval as `폰 승인: 등록됨 (패스키 XXXXXXXX, keyring.js unlock --phone)` (phone approval: registered) or `폰 승인: 등록 안 됨 (keyring.js phone add)` (phone approval: not registered), plus a line while a request is waiting. A warning line if `kernel.yama.ptrace_scope` is 0 |

- Reasons on `마지막 잠김:` (last locked)

  | Reason | Meaning |
  |---|---|
  | `미사용 시간 초과` (inactivity timeout) | The time after last use passed |
  | `최대 유지 시간 도달` (maximum unlock time reached) | The maximum unlock time (30 days at most) passed |
  | `잠금 요청 (lock · 설정 변경)` (lock request (lock, settings change)) | Ended by `$K lock`, a settings change or turning the lock off on the Lock tab |
  | `종료 신호 (시스템 종료 · 로그아웃 등)` (termination signal (shutdown, logout, etc.)) | Ended by SIGTERM, SIGHUP or SIGINT |
  | `상주 프로그램이 강제 종료됨 (...)` (the background process was killed (...)) | Ended without recording a reason (Android cleaning up background processes, device restart, etc.). The time in parentheses is the start time |

  - The record is `agent-exit.json` in the config folder (reason and time, permission 600). It holds no secrets

- While locked
  - `list` and `get NAME user|site|memo` work as usual. `get NAME` returns only the username, website and memo, never the password (without a field it prints usage and exits 2). The password is used only through `with`
  - Commands that must read or encrypt a value (`with`, `save`, `edit`, `rename`, `sync`, `import apply`) end, when not run in a terminal (AI, cron), with exit code 6 and standard error `키링이 잠겨 있습니다. keyring.js unlock 으로 PIN 을 입력하십시오.` (the keyring is locked; enter the PIN with keyring.js unlock), without a screen
    - `save` stops before opening the save window, `import apply` before reading the source files (no item is moved)
  - When the user runs the same command directly in a terminal (standard input and output both terminals), it opens the unlock screen. If the PIN is correct, it runs the same command once more; cancelling the screen ends with exit code 6. The PIN is taken only on this screen
  - `sync` ends with the line `실패: 키링이 잠겨 있습니다. keyring.js unlock 으로 PIN 을 입력하십시오.` (failed: the keyring is locked; ...) and exit code 6 (with a folder only, Bitwarden only, or both connected). `delete` deletes, and only the automatic sync that follows leaves the same `실패:` line
  - The automatic pull started by a list or by a lookup that found nothing does not run. If sync (Bitwarden, sync folder) is connected and automatic sync is not turned off, one line `잠겨 있어 동기화를 건너뜀` (skipped sync because locked) is left on standard error. Without a sync connection, this line does not appear
- Pull after unlocking: when the keyring is unlocked with `$K unlock` or the unlock screen above, and sync is connected and automatic sync is not turned off, one pull runs in the background
  - It runs regardless of the pull interval, does not make the command wait, and opens no window. Standard error gets `== 자동 받기 ==` (automatic pull) and `뒤에서 받고 있습니다 (결과는 다음 목록 때 알립니다).` (pulling in the background; the result is reported on the next list)
  - An unlock screen opened by `sync` does not start a separate pull, because that `sync` syncs right away
- Handle exit code 6 by the rule in the "Use" section of SKILL.md (tell the user, open the PIN screen with `$K unlock`, then run the same command once more). The same applies when a `sync` the user asked for ends with the `실패:` line above. For the `실패:` line from automatic sync, reconcile with `$K sync` after unlocking
- If `N시간 뒤 잠김` appears on the list's standard error, tell the user after finishing the current task (the maximum unlock time is running out and the PIN must be entered again)
  - `list` adds this line when it lists normally while unlocked and less than 1 day of the maximum unlock time remains. It does not appear while locked. `status` also shows this line only while unlocked
- PIN rules: digits only. 4 or more digits with Android Keystore, otherwise 8 or more. After 10 wrong attempts in a row, a 60-second wait is required, and each further wrong attempt doubles the wait up to 3600 seconds. Wrong current PINs on the Lock tab count too
- Termux: if the Termux:API app and `pkg install termux-api` are present, the Android Keystore signature is used together with the PIN to protect the master key (PIN of 4 or more digits). If not, the Lock tab shows a line recommending installation, and the PIN must be 8 or more digits. Regular Linux uses only the PIN
- Jobs without a terminal, such as cron, do not ask for the PIN and end with exit code 6. The background process survives closing the SSH connection. Restarting the device locks the keyring
- If Android kills background processes (battery optimization, etc.), the background process ends too and the keyring locks. If automation jobs run in Termux, recommend `termux-wake-lock` and excluding Termux from battery optimization (not verified on a real Termux device). The Lock tab shows the same advice, and when the keyring locked this way, `마지막 잠김:` in `status` says `상주 프로그램이 강제 종료됨` (the background process was killed)
- A lock turned on with Android Keystore calls `termux-keystore` directly to unlock, also from a shell reached over SSH (which may lack `TERMUX_VERSION`). Unlocking waits up to 10 seconds for Keystore (the Keystore check on the Lock tab waits 3 seconds)
- If a real password starts with `ks1:`, saving and using it work, but Bitwarden upload and folder writes treat it as ciphertext and refuse it (`암호화된 값은 보내지 않음: NAME` (encrypted values are not sent)). That item is not synced
- Lock-exempt items: items used without a PIN even while locked. For jobs without a terminal such as cron and batch jobs
  - Picking: press Enter on `잠금 제외` (Lock exempt) [선택...] (Choose...) on the Lock tab. The picker has a search field (name, user, website), a checkbox list (picked items first, Space toggles, scrolls when longer than the screen) and a `N개 선택 · 전체 M개` (N selected · M total) line. Ctrl+S or [확인] (OK) returns; Esc changes nothing
  - It applies when you press [저장] (Save) on the Lock tab (current PIN needed). The picked items' values go back to plaintext, and items no longer picked are encrypted again. The result line gets `잠금 제외 N개` (N lock-exempt)
  - While locked, `with` using only these items runs without a PIN. If another item is mixed in, exit code 6
  - The designation is kept in this device's `keyring/KS_LOCK` (`exempt`) and is not synced. The values sync like any other item. The list is part of the settings HMAC, so swapping in an edited list makes unlocking fail with `잠금 설정이 변조됨` (lock settings tampered)
  - After a rename the new name is not exempt. A missing name shows as `(없음)` (none) in the picker and can be unchecked. Turning the lock off removes the list too
  - `list` shows `잠금 제외` (lock exempt) in a fifth column, and `status` shows a `잠금 제외: N개 (A, B)` line. The values are plaintext, so these items have the same protection as before the lock

### Phone approval
Unlocks with the phone fingerprint where the PIN cannot be entered (an AI command over SSH, a server without a screen, or the user away from the device). The PIN keeps working.
The approval page, relay and formats are the same as on macOS ("Phone approval" in `references/macos-lock.md`).
The approval page shows the requesting device as `<host name> · <distribution name> · <6 characters of the device mark>` (on Termux, `Termux · <manufacturer model> · Android <version> · <device mark>`).

- Registration
  - First time turning the lock on: the registration screen follows [Save] on the Lock tab of the setup window. The PIN entered for the save is the registration confirmation, so the PIN is not asked for again. It also appears when saving a settings change while phone approval is not registered
  - Separately, later: when the user says "폰 승인 등록해줘" (register phone approval), the AI runs `$K phone add`. After the PIN screen (`PIN 으로 확인한 뒤 등록 QR 을 보입니다.`; English: `After the PIN check, the registration QR code is shown.`), the same registration screen appears and the command ends with a result line
    - If already registered, it prints the registration info and `다시 등록하려면: keyring.js phone add --replace` (to register again: ...) and ends with exit code 3. Tell the user, and if they want to register again, run it with `--replace`. The old registration is replaced when the new registration finishes; if it does not finish, the old one stays as it is
    - For an SSH command without a terminal, the PIN screen cannot be shown and it ends with exit code 1. Tell the user to run it directly in a terminal on the device (or with `ssh -t`)
  - The registration screen shows the link, a terminal QR code (when `qrencode` is installed and the window is wide enough; it fits an 80-column terminal) and the remaining time. Open it on the phone, choose or create the passkey, and approve with the fingerprint to register
  - The approval page remembers the passkey the phone browser used last, so the second device onward registers with the same passkey (a [Create a new passkey] button is there too). Each device uses its own salt, so the per-device values are unrelated even with the same passkey
  - Esc [Later]: cancels the request and does not register. Approving on the phone after closing does not register. The result line gets `폰 승인을 등록하지 않았습니다 (나중에 등록: keyring.js phone add)` (phone approval was not registered (register later: keyring.js phone add))
- Removal: for "폰 승인 지워줘" (remove phone approval), run `$K phone remove`. Turning the lock off and the lost-PIN reset also remove the registration. Removal also cancels a pending phone request, so a late approval neither restores the registration nor unlocks the keyring
- Unlock path (`$K unlock`)
  | Situation | Behavior |
  |---|---|
  | Run directly in a terminal | PIN screen. Leaving the PIN empty and pressing Enter, or [Phone approval], opens the phone waiting screen |
  | Command over SSH without a terminal (`SSH_CONNECTION` set, no `SSH_TTY`) | No PIN screen; prints a phone approval link (no Termux session or desktop window either) |
  | Other commands without a terminal | PIN screen in tmux, Termux or a desktop window as before. If none can be opened, standard error `PIN 화면을 띄울 터미널이 없어 폰 승인으로 넘깁니다` (no terminal for the PIN screen, switching to phone approval) and a phone approval link |
  | Not registered | Never switches to the phone. If no window can be opened, exit code 3 and a registration hint line |

  `KS_UNLOCK_METHOD=pin` never switches to the phone; `phone` always prints a phone approval link (same as `--phone`)
- If phone approval is registered, a command that ends locked (exit code 6) adds the line `폰 승인으로 열려면: keyring.js unlock --phone` (to unlock with phone approval: keyring.js unlock --phone) to standard error. If it is not registered, the AI says it cannot be opened now, and tells the user that they can unlock with the PIN in a terminal on the device, or that if they say "폰 승인 등록해줘" (register phone approval) next time, the keyring can be opened from outside with the phone
- After unlocking, one pull starts in the background if sync is connected (same as the PIN unlock). Phone failures do not count toward PIN failures
- Protection scope
  - Device share: a lock turned on with Android Keystore uses the same Keystore secret as the lock; otherwise the internal base-store item `keyring/KS_PHONE_KEY` (random 32 bytes, not sealed). It cannot open without the PRF value of the phone passkey
  - Malware running as the same user can read `KS_PHONE_KEY`. It still cannot open the keyring without the phone fingerprint approval
  - `KS_PHONE_KEY` is not synced to Bitwarden or the folder (`KS_` internal item). Turning the lock off and the lost-PIN reset remove it. Changing the PIN keeps the registration
  - Each unlock rotates the salt, so an old approval value cannot be reused

### Lost PIN
If the PIN is forgotten, the encrypted values saved on this device cannot be decrypted. Items synced through Bitwarden or a sync folder remain in Bitwarden and on other devices.
When the user says they forgot the PIN, open `$K setup` and tell them to choose `[PIN 분실]` (Forgot PIN) on the Lock tab. The user chooses the reset in the window. It cannot be run as a command (the AI does not run it).

- If phone approval is registered, a new PIN can be saved without resetting (items kept). On the Lock tab, leave Current PIN empty, enter the new PIN and Confirm new PIN, and press [Save]: the phone approval screen opens, and approving with the fingerprint on the phone saves the new PIN
  - The Current PIN field shows `forgot? leave empty, new PIN -> phone` (Korean: `잊었으면 비우고 새 PIN -> 폰 승인`). The `[PIN 분실]` confirmation screen has the same hint line
  - The phone approval value is received only in this process and re-wraps the master key with the new PIN (it is not handed to a waiting process). On approval, the PIN failure count is cleared and the salt is rotated
  - Esc [Cancel] cancels the request and returns to the setup screen

- Confirmation screen: states that every encrypted item on this device is deleted, Bitwarden and the folder are disconnected and the lock is turned off, that items never synced cannot be recovered, and that reconnecting the folder also brings back the items in this PC's previous file in the folder. If phone approval is registered, it also states that the registration is deleted and shows the way to save a new PIN above. The cursor starts on `[취소]` (Cancel)
- Works without the PIN or Android Keystore (including while locked and when the Keystore key is lost)
- If a sync is in progress (`sync.lock` in the config folder), the reset does not run and shows `동기화가 진행 중입니다 (<sync.lock path>). 동기화가 끝난 뒤 다시 실행하십시오. 진행 중인 동기화가 없으면 이 폴더를 지운 뒤 다시 실행하십시오.` (a sync is in progress (<path>); run it again after the sync ends; if no sync is running, delete this folder and run it again). Nothing is deleted. During the reset, `sync.lock` is held so that no sync can run in between
  - A `sync.lock` left behind by a sync that was killed (for example, a process killed on Termux) is reclaimed automatically. The holder's process number is written to `sync.lock/owner`; if that process no longer exists (or, with no `owner`, the folder is older than 10 seconds), the lock counts as stale, is removed, and the command continues. A lock held by a live process is left as is
- Order
  1. Disconnect Bitwarden and the folder (internal items, sync baseline, original modification time record, settings). This PC's file in the folder is not deleted. A device that had the folder connected keeps a reset marker (`folder.resetAt` in the settings)
  2. Delete encrypted (`ks1:`) items, `KS_BW_*` and `KS_FOLDER_KEY`; once all are deleted, delete `KS_LOCK` and `lock-fails.json`. Unencrypted items remain
     - A plaintext item whose real password starts with `ks1:` cannot be told apart from an encrypted value, so it is deleted too (its name appears in the result line)
  3. Stop the background process
- The phone approval registration (including `KS_PHONE_KEY`) is deleted too
- Result lines: `PIN 분실 초기화: 암호화된 항목 N개를 지우고 잠금을 껐습니다 (이름, ...)` (lost-PIN reset: deleted N encrypted items and turned the lock off (names)), `폰 승인 등록도 지웠습니다` (the phone approval registration was deleted too) if phone approval was registered, `연결 해지: ...` (disconnected: ...), a reconnect hint, and, when connection settings were kept, `서버 주소 · client_id · 폴더 경로는 칸에 채워 두었으니 비밀 값만 다시 입력하십시오.` (the server URL, client_id and folder path are filled in; enter only the secrets again). Report them as they are
- Before disconnecting, the non-secret connection settings (Bitwarden server URL, client_id, device ID, vault folders to sync, sync folder path) are kept in the settings file (`reconnect` in `config.json`). When reconnecting, those setup window fields are already filled, so only the client_secret, master password and sync password need to be entered again. Reconnecting with the same server and client_id also restores the device ID and the vault folder choice. Each kept setting is removed once that side is reconnected
- When Bitwarden or the sync folder is then reconnected in setup, the first sync (merge) brings the items back. Because the baseline was removed, items deleted on this device are not deleted on other devices. Turn the lock on again if needed
- After the folder is reconnected, the first sync merges this PC's previous file in the folder like another device's file (no baseline), so items that existed only in that file come back too. The same holds when the folder is reconnected under a different device name (the file under the old name stays)
  - This first sync does not use the previous file as the prior record, so it leaves no deletion markers in this PC's file. Unless one of the no-write cases below applies, this PC's file is written and the reset marker cleared (when the previous file was merged, was damaged, or is not in the folder)
  - If the previous file is damaged and cannot be decrypted, there is nothing to restore, so the line `경고: 이 PC 의 예전 파일 <파일> 을 읽지 못해 그 파일의 항목은 되찾지 못했습니다` (warning: could not read this PC's previous file <file>, so its items were not restored) is shown and the write proceeds (the reset marker is cleared). Report it as it is
  - Before overwriting this PC's file that was not merged in this run (damaged, truncated, read error, oversize), it is copied to `folder/reset-prev-<YYYYMMDD-HHMMSS>.keyring` in the config folder (permission 600) and the line `경고: 합치지 못한 이 PC 의 예전 파일 <파일> 을 덮어쓰기 전에 <복사본 경로> 로 복사했습니다` (warning: copied this PC's previous file, which could not be merged, to <copy path> before overwriting it) is shown. Report it as it is
  - In the cases below, this PC's file is not written and the line `실패: 폴더에 쓰지 못했습니다 (<cause>)` (failed: could not write to the folder) is left (exit code 1, the reset marker stays). Report the cause as it is
    - The previous file was made with a different sync password: `이 PC 의 예전 파일 <파일> 은 다른 동기화 암호로 만들어져 항목을 되찾지 못했습니다. …` (this PC's previous file was made with a different sync password, so its items were not restored). Suggest one of the following
      - Reconnect with that file's sync password: on the setup Folder tab, enter that password and choose `[저장]` (Save) without `[해지]` (Disconnect) (or run `$K folder connect` while still connected). The previous file is merged and the reset marker cleared
      - Do not restore the previous file: move the file out of the folder, then `$K sync`. With no previous file there is nothing to restore, so the write proceeds
    - Some values could not be read from the base store: `바탕 저장소에서 값을 읽지 못한 항목이 있어 PIN 분실 초기화 뒤 첫 쓰기를 하지 않았습니다: NAME, …` (the first write after the reset was not done because some values could not be read). Unlock the store, then `$K sync`
    - Items received from the previous file could not be written to the store: `PIN 분실 초기화 뒤 이 PC 의 예전 파일에서 받은 항목을 바탕 저장소에 반영하지 못했습니다: NAME, …` (the items received from the previous file could not be applied to the base store). Check the store, then `$K sync`
    - The unmerged previous file could not be copied first: `이 PC 의 예전 파일 <파일> 을 복사해 두지 못해 덮어쓰지 않았습니다 (<이유>). …` (did not overwrite this PC's previous file because it could not be copied first). Check the file's permissions or move it out of the folder, then `$K sync`
  - While the reset marker remains, do not use `[해지]` (Disconnect) or `$K folder disconnect` and then reconnect. Disconnecting a connected folder clears the reset marker, so the reconnect records the items left in the previous file as deleted and deletes them on other devices too. To finish without restoring the previous file, move the file out of the folder and run `$K sync`
  - `$K folder disconnect` right after the reset (when the folder is already disconnected) does not clear the reset marker

