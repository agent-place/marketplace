# macOS lock (Touch ID)

Follow this document when `uname` is `Darwin` and the request concerns the keyring lock. `$D` is the skill folder's `scripts/` (see the top of SKILL.md).
The Linux PIN lock is "PIN lock" in `references/linux.md`. This document applies to macOS only.

This is an optional feature that locks saved passwords with Touch ID. It is off by default. While it is off, the output and behavior of every command are the same as in 3.3.0 (reading a value does not run `keyring`).
When turned on, the password of each item is encrypted (`ks1:`, AES-256-GCM) with a per-device master key and stored in the keychain. The master key is wrapped with a Secure Enclave key of this Mac. Once Touch ID approves, the resident program `keyring` keeps it in memory only.
User names, websites and memos are not encrypted. While locked, the list and `get NAME user|site|memo` still work.

The resident program is the app bundle `$D/mac/AgentKeyring.app`, and its executable is `$D/mac/AgentKeyring.app/Contents/MacOS/keyring`. Activity Monitor and the Touch ID window show its display name `키링` (`Agent Keyring` on an English OS).
Even when locked, the resident program and the menu bar icon stay, and only the master key is cleared from memory.

## Turning on, changing settings, turning off
- When the user says "키링 잠금 켜줘" (turn on the keyring lock), open the setup window on the Lock tab (`KS_SETUP_TAB=lock osascript -l JavaScript $D/bw.js setup`, timeout 300000). `설정…` (Settings…) in the menu bar also opens the Lock tab directly
- At the top of the Lock tab is the `잠금 사용` (Use lock) toggle. It starts in the current state (off on a fresh install)
  - While off, the time fields cannot be used
  - Turning it on fills the recommended values (15 minutes after last use, 4 hours maximum) when all time fields are empty. The values can be edited
  - The toggle takes effect only on [저장] (Save)
- There are two groups of time fields, each entered as days, hours and minutes

  | Field | Rule |
  |---|---|
  | 마지막 사용 후 (After last use) | Locks once this time has passed since the last request. Background syncs such as the pull right after unlocking and automatic pulls do not count as requests. If all are empty, the lock does not use idle time |
  | 최대 유지 (Maximum) | Locks once this time has passed since unlocking, even while in use (see "Lifetime rules" below). If all are empty, there is no maximum time (30-day cap since unlocking) |
  | Limit | Each group totals 30 days (2,592,000 seconds) or less. When turning the lock on, fill in at least one time field |

- [저장] (Save) (toggle on): when the lock is not in use, turns it on (encrypts every plaintext item in the keychain as `ks1:`); when it is in use, changes only the times. Turning on and changing settings need Touch ID approval
  - When turning on, it first checks once with Touch ID that unlocking works, before encrypting anything. If not approved, nothing changes (items stay plaintext, the lock stays off)
  - If phone approval is not registered, the `Register Phone Approval` window follows the save (see "Phone approval" below). It starts from the same Touch ID, so authentication is not asked for again. Pressing [Later] does not register
- At the bottom of the Lock tab there is a phone approval status line: `Phone approval: registered (passkey XXXXXXXX)` or `Phone approval: not registered · Save opens the registration window next`. There is no separate phone approval field
- [저장] (Save) (toggle off): when the lock is in use, turns it off (keeping data). Every value goes back to plaintext
  - Items and sync connections are kept, and the phone approval registration is removed. A confirmation window comes first. If locked, Touch ID approval is requested first
  - When the lock is not in use, nothing changes (`잠금을 사용하지 않습니다(바꾼 것 없음)`, lock not in use (nothing changed))
- [키링 초기화] (Reset keyring): see "Keyring reset" below
- Saving with the maximum empty shows `최대 사용 안 함` (maximum not used) in the result message
- Turning the lock on clears the temporary lock (use block, below)
- `잠금 제외` (Lock exempt) [선택...] (Choose...) on the Lock tab: picks lock-exempt items (see "Lock-exempt items" below)
- The AI does not choose the times or settings. The user enters them in the window, or the AI requests a phone approval with the values the user stated ("Settings change" under "Phone approval" below). `lock.sh` cannot turn the lock on or off

## Temporary lock (use block)
A light lock set by "키링 잠가줘" (lock the keyring, `lock.sh lock`) while the lock is not in use. Use it to stop agents and scripts from taking values out through the keyring while you are away.
- Values are not encrypted. The keychain plaintext stays as it is, and direct reads of the keychain (`security` command and so on) are not blocked. To encrypt the values too, turn the lock on (above)
- Setting it needs no approval. It only writes a marker file (`hold.json` in the config folder, with the time it was set) and does not start the resident program. It survives restarts
- While it is on, commands that need a value (`with-keyring.sh`, `save.sh`, `edit.sh`, `rename.sh`, `sync.sh` and so on) open a Touch ID (or Apple Watch, or login password) window; if approved, the temporary lock is released and the command continues. If not granted, exit code 6 with `키링이 임시 잠금(사용 차단) 상태입니다. Touch ID 로 승인한 뒤 다시 시도하십시오.` (`The keyring is on hold (temporary lock). Approve with Touch ID, then try again.` on an English OS)
- Releasing: `lock.sh unlock` (Touch ID window) or the window of a command that needs a value. When approved, `임시 잠금을 풀었습니다` (released the hold). If it is not on, 0 without a window
- Phone approval: with phone approval registered for the temporary lock ("Registration for the temporary lock" under "Phone approval" below), `lock.sh unlock --phone` also releases it. From a session without a screen (SSH) only phone approval can release it. Without a registration, release it at the Mac
  - With a registration, the exit code 6 reason of commands that need values gets the next line `폰 승인으로 풀려면: lock.sh unlock --phone` (to release with phone approval: ...)
- Listing and opening the setup window still work (they do not read values). Automatic pulls and automatic syncs are skipped with `잠겨 있어 동기화를 건너뜀` (skipped sync because locked)
- `lock.sh status` shows `잠금: 사용 안 함, 임시 잠금(사용 차단) 걸림 (MM-DD HH:MM) (lock.sh unlock)` (lock not in use, temporary lock on) and the phone approval line (`폰 승인: 등록됨 (패스키 XXXXXXXX, 임시 잠금용, lock.sh unlock --phone)` (registered, for the temporary lock) or `폰 승인: 등록 안 됨 (lock.sh phone add)` (not registered))
- The AI does not delete `hold.json`. Releasing goes through the user's approval (Touch ID)

## Lock-exempt items
Picks items to use without Touch ID while the lock is in use. For unattended batch, cron and SSH jobs.
- Picking: [선택...] (Choose...) on the `잠금 제외` (Lock exempt) row of the Lock tab (toggle on). The picker has a search field (name, user, website), a checkbox list (picked items first, scrolls past 12 rows) and a `N개 선택 · 전체 M개` (N selected · M total) line
  - [확인] (OK) only remembers the picked list. It applies when you press [저장] (Save) on the Lock tab (Touch ID approval). [취소] (Cancel) changes nothing
  - A missing name (a renamed or deleted item) shows as `(없음)` (none); uncheck it to drop it from the list
- Saving turns the picked items' values back to plaintext and re-encrypts items that are no longer picked. The result message gets `잠금 제외 N개` (N lock-exempt)
- While locked, a command that uses only these items (`with-keyring.sh` and so on) runs without a Touch ID window. If an item that is not lock-exempt is mixed in, it is a Touch ID window as before (exit code 6 if not granted)
- While unlocked, saving, editing or pulling these items writes plaintext. A real value that starts with `ks1:` cannot be told apart from plaintext, so it is encrypted
- The designation is kept in this Mac's lock settings (`exempt` in `keyring/KS_LOCK`) and is not synced. The values sync like any other item. To exempt them on another device, pick them there separately
- The list is included in the lock settings' verification value (HMAC). Swapping in an edited list makes unlocking fail with `잠금 설정이 변조됨` (lock settings tampered)
- After a rename the new name is not exempt (it is encrypted). Pick it again if needed
- Turning the lock off removes the list too (deleted with the lock settings). The temporary lock (use block) is set only while the lock is not in use, so the two never overlap
- The list (`kc.js list`) shows `잠금 제외` (lock exempt) in a fifth column, and `lock.sh status` shows a `잠금 제외: N개 (A, B)` (lock exempt: N (A, B)) line. The menu bar does not show it
- The AI does not choose or change the list. When a batch job stops because of the lock, it points the user to this feature

## Unlocking and time rules
- While the lock is in use, when a command that needs a value (`with-keyring.sh`, `save.sh`, `edit.sh`, `rename.sh`, `sync.sh`, `import.sh`, `migrate.sh`) meets a locked value, a Touch ID window opens automatically. The window reason is `에이전트 키링 잠금 해제` (`Unlock agent keyring` on an English OS)
  - If approved, the command continues. If Touch ID is unavailable (for example, the lid is closed), approve with Apple Watch or the login password
  - If several commands request an unlock at the same time, one window opens; once it is approved, the waiting commands continue without a window. If the window is cancelled, the waiting commands open their windows one after another when no resident program is running; when a locked resident program exists, all the waiting commands exit with exit code 6 at once
  - After approval, if sync is connected, one pull runs in the background (regardless of the interval, without making the command wait). Items that remain plaintext are encrypted again at that point
- A locked resident program unlocks itself with Touch ID. The menu bar's `잠금 해제…` (Unlock…) and a command that requests a value open the same window
- The time rules are N after last use and at most M after unlocking (see "Lifetime rules" below)
- Immediate lock: sleep, screen lock, user switch (fast user switching), `지금 잠그기` (Lock Now), `lock.sh lock`. Restarting the Mac also locks it
- If the resident program was killed and only the socket file remains, it counts as locked
- While locked, listing and `sync.sh --pull` (the background pull) do not open a Touch ID window. If sync is connected and auto sync is not turned off, only one line `잠겨 있어 동기화를 건너뜀` (skipped sync because locked) goes to standard error. A `sync` run directly has to open values, so the Touch ID window appears

## Lifetime rules
When time passes the keyring only locks; the resident program does not exit (3.11.0). The menu bar icon stays while locked, and the next request or the menu's `잠금 해제…` (Unlock…) unlocks it with Touch ID.

| Rule | When it passes |
|---|---|
| After last use | Locks |
| Maximum | Locks even while in use. Counted from each unlock |
| No maximum time (empty) | Locks 30 days (a real 30 days) after unlocking |

- While locked, the time rules are not checked (the timer stops)
- The resident program exits on: `키링 끝내기` (Quit Keyring), turning the lock off or resetting the keyring, logout or restart, a lock of a resident program started from a session without a screen (SSH; see "Exit code 6" below), a lock of an outdated resident program (below)
- After it exits, the next request for a value shows the Touch ID window and starts it again
- Outdated resident program: its app was replaced or deleted by an update or reinstall, or a keyring command from another install path with a newer `VERSION` made a request
  - While unlocked it keeps working, and at the next lock it exits instead of locking
  - While locked, the next request from a session with a screen ends it and starts the new version. This takes the one Touch ID window the request needs anyway. Requests from SSH leave it alone

## Exit code 6
When the unlock is not granted, the command ends with exit code 6 and standard error `키링이 잠겨 있습니다. Touch ID 로 잠금 해제를 승인한 뒤 다시 시도하십시오.` (the keyring is locked; approve the unlock with Touch ID, then try again). The command is not run.
On an English OS the same message comes in English: `The keyring is locked. Approve the unlock with Touch ID, then try again.`
If phone approval is registered, the line `To unlock with phone approval: lock.sh unlock --phone` follows (Korean: `폰 승인으로 열려면: lock.sh unlock --phone`).
- Causes: the Touch ID window was cancelled, no response for 60 seconds, a session that cannot show the window (such as an SSH login), or a run that blocks the window, such as the background pull (`--no-prompt`)
- A session without a screen (SSH) gets no window on the Mac's screen even when a locked resident program exists, and exits with code 6
- A resident program started from an SSH session (for example after a phone approval unlock) exits when it locks (lock request, idle expiry, screen lock, sleep, user switch) instead of staying locked. A locked one could not show the Touch ID window, so even requests at the Mac would end with 6 without a window. Later requests at the Mac show the Touch ID window. `status` shows `locked` and its reason (`last`)
- What the AI does
  1. Tell the user in one line and ask them to approve Touch ID
  2. After approval, run the same command once more. The window appears again. An SSH session cannot show the window, so tell the user to unlock with `lock.sh unlock` in a local terminal on the Mac (an unlocked state also applies to SSH commands). Screen lock and sleep lock the keyring at once, so this works only while the Mac's screen stays unlocked
     - If the user is away from the Mac and phone approval is registered (the `To unlock with phone approval` line), follow the unlock steps in "Phone approval" below. If it is not registered, say it cannot be opened now, and tell the user that if they say "폰 승인 등록해줘" (register phone approval) at the Mac next time, the keyring can be opened from outside with the phone
  3. If they cancelled or it ends with 6 again, stop and tell them
- If a Touch ID window the user did not ask for appears, tell them not to approve it and to cancel. Other programs can show a window that looks the same
- `sync` ends with exit code 6. `save.sh` requests an unlock before opening the save window and ends with 6 if it is not granted. `import.sh` and `migrate.sh` stop on the spot when they meet 6 (items already handled stay as they are)
- The meaning of exit code 4 (sync needs unlocking, master password) does not change

## Commands
`$D/lock.sh` does only the following.

| Command | Action |
|---|---|
| `$D/lock.sh status` | State lines (no secret values). `잠금: 사용 안 함` (lock not in use; with `, 임시 잠금(사용 차단) 걸림` (temporary lock on) appended when the temporary lock is on), `잠금: 잠김 (lock.sh unlock)` (locked), `잠금: 열림, ... 최대 MM-DD HH:MM까지` (unlocked, ... until MM-DD HH:MM at most; unlock time + maximum time). With lock-exempt items, a `잠금 제외: N개 (A, B)` (lock exempt: N (A, B)) line |
| `$D/lock.sh lock` | Locks now. Exit code 0 even if already locked. When the lock is not in use, sets the temporary lock (use block, above) |
| `$D/lock.sh unlock` | Opens the Touch ID window and unlocks (or releases the temporary lock). If already unlocked or not on hold, 0 without a window. 6 if not granted |
| `$D/lock.sh unlock --phone` | Prints a phone approval link and exits at once (see "Phone approval" below). If already unlocked, 0 without a link. If the lock is not in use, the link releases the temporary lock (if it is not on: `키링이 임시 잠금 상태가 아닙니다` (the keyring is not on hold) and 0). Phone approval not registered: 1 |
| `$D/lock.sh phone add [--page URL]` | Registers phone approval (at the Mac). After Touch ID, opens the `Register Phone Approval` window and waits for the result. Registered 0, [Later], denied or timed out 6, a session without a screen (SSH and so on) 1. If the lock is not in use, registers for the temporary lock |
| `$D/lock.sh settings --phone [--idle TIME] [--max TIME]` | Prints a phone approval link for a time settings change and exits at once ("Settings change" below). TIME is `1d2h30m` · `6h` · `45m` · `0` (off), at most 30 days. A field not given keeps its current value. Same values: 0 without a link; bad format or both 0: 2; phone approval not registered: 1 |
| `$D/lock.sh phone remove` | Removes the phone approval registration (the temporary lock registration if the lock is not in use). It does not lower security, so it is removed without authentication |
| `$D/lock.sh phone wait [SEC]` | Waits for the result of the last phone request (registration or approval). 0 on success, 6 if denied or timed out |

- While locked, `status` shows the last lock reason as `마지막 잠김: <reason> (time)` (last locked: reason). The reasons are `미사용 시간 초과` (idle time exceeded), `최대 시간 도달` (maximum time reached), `지금 잠그기` (Lock Now), `잠자기` (sleep), `화면 잠금` (screen lock), `사용자 전환` (user switch), `종료 신호` (termination signal), `키링 끝내기` (Quit Keyring) and `강제 종료됨` (killed)
- While unlocked, it shows up to the 5 latest `최근 요청: <action> <name> <time>` (recent request) lines, and adds `N시간 뒤 잠김` (locks in N hours) when less than 1 day remains until the next lock (whichever of the two time rules comes first), or `N분 뒤 잠김` (locks in N minutes) when less than 1 hour remains
- If the lock is in use, `status` appends the line `폰 승인: 등록됨 (패스키 XXXXXXXX, lock.sh unlock --phone)` (phone approval: registered (passkey XXXXXXXX, ...)) or `폰 승인: 등록 안 됨 (lock.sh phone add)` (phone approval: not registered)
- When the user says "키링 잠가줘" (lock the keyring), run `lock.sh lock`. When they say "잠금 상태" (lock status), run `lock.sh status`. If a temporary lock was set, also tell them that values are not encrypted
- Unless the user asked, the AI does not open an unlock window with `lock.sh unlock`. Retrying after exit code 6 also happens after telling the user

## Phone approval
An optional feature that unlocks with the phone's fingerprint while you are away from the Mac. It also works while the Mac screen is locked. The Touch ID path stays; the phone path is a second copy of the master key, wrapped once more.

- Parts
  - Approval page: `https://agent-place.github.io/marketplace/keyring/` (repository `docs/keyring/`). Static files; no external scripts are loaded
  - Phone passkey: created on the phone at registration (Android Chrome, Google Password Manager, or anything else that supports the WebAuthn `prf` extension). Fingerprint authentication yields a PRF value
  - Mac key share: a Secure Enclave key without a user-presence condition (`AfterFirstUnlockThisDeviceOnly`). It never leaves the Secure Enclave
  - Relay: `ppng.io` (Piping Server). Only ciphertext passes, through a random path made per request
- The master key opens only with both the Mac key share and the phone PRF value. Neither one alone opens it
- The request is carried after `#` in the link (not sent to any server). The link holds no secret. The phone response is encrypted with a one-time key made per request
- The link is about 260 characters (request format v2, measured). The passkey ID is not put in the link; the approval page uses the passkey it remembered in that phone browser
- The approval page shows the requesting device as `<computer name> · macOS <version> · <6 characters of the key fingerprint>`. If the device name is not one you requested from, do not approve
- A key opened through the phone path is checked against the settings verification value to confirm it is the real master key. The PRF salt changes on every unlock, so an old response cannot be reused
- The open time follows the same time rules as a Touch ID unlock. The immediate-lock rules are also the same

Registration (once, at the Mac)
- First time turning the lock on: setup window Lock tab [Save] → Touch ID → the `Register Phone Approval` window follows the save. Authentication is not asked for again
- Separately, later: when the user says "폰 승인 등록해줘" (register phone approval), the AI runs `lock.sh phone add` (timeout 600000, including the Touch ID time). After Touch ID the same window appears, and the command ends with a result line when the window closes
  - If already registered, the confirmation window `Phone approval is already registered (passkey XXXXXXXX)` comes first. With [Register Again], the old registration is replaced when the new registration finishes; if the new registration is not finished, the old one stays in use
  - In a session without a screen such as SSH, Touch ID cannot be received, so it ends with `Cannot register from a session without a screen (SSH and so on). Run it at the Mac.` (exit code 1)
- Registration window
  1. Scan the QR code with the phone camera, or send the link to the phone with [Copy Link] and open it. The remaining time is shown (5 minutes)
  2. The first time, [Create a new passkey and approve with fingerprint] creates the passkey and authenticates once more with the fingerprint. If that phone browser already registered another device (Mac or Linux), [Approve with the existing passkey fingerprint] uses the same passkey ([Create a new passkey] is also there). Each device uses its own salt, so the per-device values are unrelated even with the same passkey
  3. When registered, the window shows `Registered phone approval (passkey XXXXXXXX)` and [OK] closes it. The Lock tab status line and `lock.sh status` show `폰 승인: 등록됨` (phone approval: registered)
  - [Later]: cancels the request. Approving on the phone after closing the window does not register. It appears again the next time you save on the Lock tab

Unlocking (while away)
1. When the user asks to "unlock with the phone", the AI runs `lock.sh unlock --phone`
2. The AI passes the printed link to the conversation. The link is valid for 5 minutes. If the tool can run commands in the background, start `lock.sh phone wait` in the background. Then end the response
3. The user opens the link on the phone, presses [Approve with fingerprint] and authenticates with the fingerprint
4. When the background wait reports completion, or when the user says they approved, the AI runs `lock.sh phone wait` (timeout 330000 or more). 0 means unlocked, 6 means denied or timed out

- Why `phone wait` is not run in the foreground in the response that passes the link: a user reading the conversation remotely or on the phone receives the message only when the response ends. Waiting in the same response lets the 5 minutes pass while the link is unseen

- Why the link is printed first and the command exits: the AI's command tool shows output only after the command ends. A detached waiting process receives the response and leaves the result in `phone.json` in the settings folder. A new request ends the old waiting process
- The AI runs `unlock --phone` only when the user asks (same rule as `unlock`). If the user receives an approval link they did not ask for, tell them not to open it

Settings change (away from the Mac)
1. When the user asks to change the lock times, the AI runs `lock.sh settings --phone --idle <time>` (or `--max`) with the values the user stated. If it is unclear which field they mean, ask first
2. Pass the link and wait as for the unlock (background `phone wait`, end the response)
3. The approval page title is `키링 잠금 설정 변경` (Change keyring lock settings), and the `바뀌는 설정` (New settings) field shows lines like `마지막 사용 후: 2시간 → 6시간` and `최대 유지: 1일 (그대로)`. If the values differ from the request, do not approve
4. On approval the waiting process opens the master key with the phone value, saves the new settings and rotates the salt. Result line: `잠금 설정을 바꿨습니다: 마지막 사용 후 6시간, 최대 유지 1일 (열려 있는 키링에 적용)` (changed the lock settings ... applied to the unlocked keyring). If the keyring is locked it ends with `(다음 잠금 해제부터 적용)` (applies from the next unlock)

- Why each change needs its own approval instead of allowing it for the whole session: in a session opened with phone approval, the AI or another process runs the commands. If the session state alone allowed changes, the lock times could keep growing without the user knowing
- The phone response carries the approved values, and they are saved only when they match the request. If the lock settings changed after the request (another change, a registration change, the salt rotation of an unlock), nothing is saved
- A running unlocked agent restarts with the new settings (same as Lock tab [Save]). The max hold start time is reset then
- Turning the lock on or off and registering phone approval still happen only at the Mac
- Changing the approval page URL requires registering the passkey again (the passkey is bound to the page domain). `--page` is for another URL used in tests

Removing the registration
- "폰 승인 지워줘" (remove phone approval; phone lost, replaced and so on): `lock.sh phone remove`. Result: `Removed the phone approval registration`. The passkey stays on the phone, but it cannot be used without this Mac's key share
- Removal also cancels a pending phone request (registration or unlock). If the registration was removed or replaced after a request, a late approval for that request does not unlock the keyring
- Turning the lock off (turn off [잠금 사용] (Use lock) on the Lock tab and [Save]) and [Reset keyring] also remove the registration. After turning the lock back on, register again following the save on the Lock tab. The passkey left on the phone can be reused with [Approve with the existing passkey fingerprint]

Registration for the temporary lock (lock not in use)
- Even without the lock, "폰 승인 등록해줘" (register phone approval) runs `lock.sh phone add`. After Touch ID (or the login password) the same registration window opens. Result line `폰 승인을 등록했습니다 (패스키 XXXXXXXX, 임시 잠금용)` (registered, for the temporary lock)
- Then the temporary lock can also be released by phone approval (`lock.sh unlock --phone`; passing the link and `phone wait` work as in "Unlock (from outside)" above). Result line `폰 승인으로 임시 잠금을 풀었습니다` (released the temporary lock with phone approval)
- The temporary lock has no master key. At registration a random value is wrapped with the Mac key share and the phone PRF value and kept in `phone-hold.json` in the settings folder. On release, whether the phone response opens this value confirms that the registered passkey approved this request made by this Mac. Each request has a new one-time key and expiry, and every release rotates the salt and wraps a new value, so replaying an old response or bringing the response to another request does not release it
- Why the settings folder and not the keychain: a user who can change this file can also delete `hold.json`. It is the same protection level as the temporary lock, and values are plaintext anyway
- Turning the lock on removes the temporary lock registration. Register again for the lock following the save on the Lock tab (the same phone passkey can be reused)
- The temporary lock registration does not change lock times (`settings --phone`), because the lock is not in use

## Menu bar
- While the resident program is running, the menu bar shows a key-ring icon: filled while unlocked, outline while locked. It does not appear in the Dock
- The icon stays after locking. It disappears when the resident program exits, for example after `키링 끝내기` (Quit Keyring) (see "Lifetime rules" above)
- On a macOS without the key-ring symbol, the `key.fill` and `key` symbols are used instead
- Menu while unlocked
  - First line: `잠금 해제됨 · N분 뒤 잠김` (Unlocked, locks in N minutes; `Unlocked · locks in Nm` on an English OS). The remaining time is whichever of the two time rules comes first
  - Up to 5 recent requests: `name · program · HH:mm`, newest on top
  - `지금 잠그기` (Lock Now): locks immediately
  - `설정…` (Settings…): opens the setup window on the Lock tab
  - `키링 끝내기` (Quit Keyring): ends the resident program (last lock reason `키링 끝내기`)
- Menu while locked
  - First line: `잠김 · <reason> <HH:mm>` (Locked; `Locked · <reason> <HH:mm>` on an English OS)
  - `잠금 해제…` (Unlock…): opens the Touch ID window and unlocks
  - Recent requests (not cleared by locking), `설정…`, `키링 끝내기`
- Hovering the mouse over the icon shows a tooltip with the remaining time down to the second (`잠금 해제됨 · 1시간 23분 45초 뒤 잠김`; `Unlocked · locks in 1h 23m 45s` on an English OS). The tooltip appears after 0.1 seconds (the macOS default is about 1 second) and refreshes every second while the mouse stays. While locked it matches the first menu line
- Lock warning
  - When the next lock is 1 minute or less away, the icon blinks every 0.5 seconds. With `Reduce motion` on under Accessibility in System Settings, it shows an orange icon instead of blinking
  - The first line is then in seconds (`잠금 해제됨 · N초 뒤 잠김`; `Unlocked · locks in Ns` on an English OS)
  - If the next lock comes from the time-after-last-use rule, `계속 쓰기` (`Keep Using` in English) appears. Choosing it sets the last-use time to now and stops the warning. The maximum time cannot be postponed, so it does not appear then
  - Locks that cannot be predicted, such as sleep, screen lock and user switch, get no warning
- Turning the lock off and keyring reset also end the resident program, so no icon stays. From the command line, `$D/mac/AgentKeyring.app/Contents/MacOS/keyring quit` ends it
- Recent requests contain no values. Only the name, the requesting program and the time are shown

## Another Mac, and Macs without Secure Enclave
- A Mac without Secure Enclave (an Intel Mac without a T2 chip) cannot use the lock. The Lock tab shows `이 Mac 은 Secure Enclave 가 없어 잠금을 사용할 수 없습니다.` (this Mac has no Secure Enclave, so the lock cannot be used) and disables [저장]
- The lock key cannot be taken out of the Secure Enclave, so it cannot move to another Mac. On a new Mac where only `KS_LOCK` came along through a keychain restore or transfer, the Lock tab shows `이 Mac 에서 잠금 키를 쓸 수 없습니다(다른 Mac 에서 옮겨 온 설정). [키링 초기화] 로 다시 설정하십시오.` (the lock key cannot be used on this Mac; settings moved from another Mac; set it up again with [Reset keyring]) and disables [저장]. Encrypted items cannot be opened in this state
- On that Mac, a command that reads a value ends without a Touch ID window, with exit code 1 and `이 Mac 에서 잠금 키를 쓸 수 없습니다(다른 Mac 에서 옮겨 온 설정). 셋업 창 잠금 탭의 [키링 초기화] 로 다시 설정하십시오.` (on an English OS: `The lock key cannot be used on this Mac (settings moved from another Mac). Set it up again with [Reset keyring] on the Lock tab of the setup window.`). `with-keyring.sh` also ends with 1, not 44. The AI does not run it again and passes the message on as is
- When moving to a new Mac: sync items on the old Mac with Bitwarden or a sync folder; on the new Mac do [키링 초기화], connect sync again to receive the items, then turn the lock on again
- Alternatively, turn the lock off on the old Mac (items return to plaintext) and then move

## Keyring reset
A recovery path for states that Touch ID cannot unlock (settings moved from another Mac, a lost Secure Enclave key, and so on). It runs only from [키링 초기화] on the setup window's Lock tab. `lock.sh` and `bw.js` have no command for it (the AI does not run it).
- Confirmation window: it says that all encrypted items on this Mac, the Bitwarden and folder connection info and the lock settings (including the phone approval registration) are deleted and the lock is turned off
- It works without Touch ID. It can run while locked, and no Touch ID window appears
- If a sync is in progress (`sync.lock`), it refuses and deletes nothing. A stale `sync.lock` whose holder process no longer exists is reclaimed automatically and does not cause a refusal (see "Stale sync.lock" below). Message: `동기화가 진행 중입니다(<설정 폴더>/sync.lock). 진행 중인 동기화가 없으면 이 폴더를 지운 뒤 다시 실행하십시오.` (a sync is in progress; if none is running, delete this folder and run again)
- If any item could not be read, it refuses because it cannot tell whether the item is `ks1:` (`값을 읽지 못한 항목이 있어 키링을 초기화하지 않았습니다: <name> ...`, the lock was not reset because some items could not be read). Check keychain access and run again
- Order
  1. Disconnect Bitwarden and the folder (internal items, base state, original-modification-time ledger, settings). This Mac's file in the folder is not deleted
  2. Delete the `ks1:` items, `KS_BW_*` and `KS_FOLDER_KEY`, then delete `KS_LOCK`. Items that are not encrypted stay
  3. Stop the resident program
- Result line: `키링을 초기화했습니다: 암호화 항목 N개 삭제. 셋업에서 Bitwarden · 폴더를 다시 연결하십시오.` (keyring reset: N encrypted items deleted; reconnect Bitwarden and the folder in setup). If phone approval was registered, `, 폰 승인 등록 삭제` (phone approval registration deleted) is added after `N개 삭제`. When connection settings were kept, `서버 주소 · client_id · 폴더 경로는 칸에 채워 두었으니 비밀 값만 다시 입력하십시오.` (the server URL, client_id and folder path are filled in; enter only the secrets again) follows. Tell it to the user as is
- Before disconnecting, the non-secret connection settings (Bitwarden server URL, client_id, device ID, vault folders to sync, sync folder path) are kept in the settings file (`reconnect` in `config.json`). When reconnecting, those setup window fields are already filled, so only the client_secret, master password and sync password need to be entered again. Reconnecting with the same server and client_id also restores the device ID and the vault folder choice. Each kept setting is removed once that side is reconnected
- Connecting the folder sync again receives the items with the first sync. Items that were in this Mac's old file left in the folder also come back, without deletion records (the same if connected under a changed device name)
  - If the old file is corrupted, truncated, unreadable or over the size limit, a warning line is printed and, before overwriting, the file is copied to `folder/reset-prev-<time>.keyring` (permission 600) in the config folder. If the copy fails, nothing is written
  - If the file was made with a different sync password, nothing is written and the file name is shown. On the setup window's Folder tab, press [저장] with that password without [해지] (disconnect), or move the file out of the folder and sync again
  - Do not use [해지] on the Folder tab before the first sync finishes. If you disconnect and connect again, the items in the old file are treated as deleted on other devices
- Items that were not synced with Bitwarden or a sync folder cannot be recovered

## Stale sync.lock
`sync.sh` and `bw.js` (turn on, turn off, change settings, reseal, keyring reset) block concurrent runs with the `sync.lock` folder in the config folder. The holder's process number is written to `sync.lock/owner`.
- If the holding process no longer exists, the lock counts as stale: it is reclaimed automatically and the command continues. If there is no `owner`, the lock counts as stale only when the folder is older than 10 seconds
- Reclaiming is done by renaming the folder, so only one process succeeds even when several try at once
- A lock held by a live process is not reclaimed. The command then ends with `다른 동기화가 진행 중입니다` (another sync is in progress)
- Windows holds it by keeping the file open, so the next sync simply takes a file left by a killed sync

## Protection scope and limits
- While locked, copying keychain items, backups or settings files yields only encrypted values (`ks1:`). The master key can only be unwrapped with this Mac's Secure Enclave key, and every unwrap needs Touch ID (or Apple Watch, or login password) approval. If phone approval is registered, fingerprint approval on the registered phone also unwraps it
- With phone approval registered, the keyring can also be opened with the registered phone's fingerprint while you are away from the Mac. The Mac key share has no user-presence condition, so malware running with the same user's permission, working together with the approval page's administrator, could open it without the phone fingerprint. Salt rotation limits this to the time since the last unlock. If this is not acceptable, do not register, or remove it with `lock.sh phone remove`
- While unlocked, a program running with the same user's permission can request values from the resident program. The lock does not stop this request. Check recent requests in the menu bar and with `lock.sh status`
- The resident program is signed with the hardened runtime (ad-hoc signature). Whether this setting prevents another program from attaching a debugger to the resident program and reading its memory has not been measured (미측정, a manual check item)
- When the lock is turned on, a verification value (HMAC) made with the master key is attached to the settings (time rules). An attempt to lengthen the time limit by editing the settings is rejected as tampering. Swapping an item's user or website is also rejected as tampering
- `ks1:` values are not uploaded to Bitwarden and are not written to the sync folder file. Sync exchanges plaintext while unlocked
- A real password that starts with `ks1:` cannot be told apart from an encrypted value. It is refused for upload and folder writes (`암호화된 값은 보내지 않음: NAME`, not sending encrypted value). Use that item on this Mac only. Keyring reset also treats it as an encrypted item and deletes it
- A session without a screen (SSH) cannot show a Touch ID window. Requesting a locked value ends with exit code 6 without a window, even when a locked resident program exists. An SSH command run while the lock is unlocked opens the value, but only while the Mac's screen stays unlocked, because screen lock and sleep lock the keyring at once
- A Mac without Secure Enclave cannot use the lock (above)
- The temporary lock (use block) only blocks keyring commands. A program running with the same user's permission can read the keychain plaintext directly or delete the marker file (`hold.json`)
- Lock-exempt values are plaintext, so they can be read from the keychain and backups even while locked. The protection is the same as with the lock not in use
- A tmux or screen session started in the GUI session and attached over SSH shares the console security session, so a Touch ID window can appear on the Mac's screen. Only a person at the Mac can approve it
- If a locked resident program is force-killed (`kill -9`), `status` shows the previous lock reason, not `강제 종료됨` (killed)
- An already-locked resident program keeps the first lock reason. A different reason that comes later does not replace it
- Whether a resident program started from an SSH session receives the Mac's screen lock and sleep signals has not been checked (not measured). If it does not, it exits only at the idle time or the maximum time
- Hands-on checks: Touch ID, a closed lid, sleep, user switch, the menu bar, SSH, restart and settings from another Mac are checked by a person. The automated tests use the test build's mock wrapping (Secure Enclave and Touch ID are not used in automated tests)
