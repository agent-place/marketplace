# agent-keyring on macOS

[한국어](macos.md) | **English**

[Back to README](../README.en.md)

The basic features on macOS are covered in the [README](../README.en.md), and saving and copying in detail in [Usage Details](usage.en.md). This document covers the lock.

## Touch ID lock

On macOS, saved passwords can be locked with Touch ID.

It is off by default, and while the lock is not set up, the output and behavior of every command are the same as in 3.3.0.

When the lock is set up, the password of each item is encrypted (`ks1:`, AES-256-GCM) with a per-device master key and stored in the keychain.

The master key is wrapped with a Secure Enclave key of this Mac. Once Touch ID approves, the resident program (`keyring`) keeps it in memory only.

The resident program is the app bundle `scripts/mac/AgentKeyring.app` (executable `Contents/MacOS/keyring`). Activity Monitor and the Touch ID window show its display name "키링" ("Agent Keyring" on an English OS).

Even when locked, the resident program and the menu bar icon stay, and only the master key is cleared from memory.

Usernames, websites and notes are not encrypted, so the list can still be read while locked.

### Setup

To set up the lock, please ask the agent "키링 잠금 켜줘" (turn on the keyring lock), or open the setup window (`osascript -l JavaScript scripts/bw.js setup`) and go to the Lock tab.

The "Use lock" (잠금 사용) toggle at the top of the Lock tab sets whether the lock is used, and takes effect only on [Save].

While the toggle is off, the time fields cannot be edited. Turning it on fills the recommended values (15 minutes after last use, 4 hours maximum) when all time fields are empty; the values can be edited.

Times are entered in days, hours and minutes fields.

| Field | Rule |
|---|---|
| After last use (마지막 사용 후) | Locks once this time has passed since the last request<br>If all fields are empty, it does not lock on inactivity |
| Maximum (최대 유지) | Locks once this time has passed since unlocking, even while in use (see "Lifetime rules" below)<br>If all fields are empty, there is no maximum time (locks 30 days after unlocking) |
| Limit | Each of the two groups totals 30 days or less<br>When setting up the lock for the first time, at least one time field must be filled in |

- [Save] (toggle on): turning the lock on and changing settings need Touch ID approval
  - When the lock is not in use: checks once with Touch ID that unlocking works, then turns the lock on and encrypts every plaintext item in the keychain
    - If not approved, nothing changes
  - When the lock is in use: changes only the times
  - Saving with the maximum empty shows "최대 사용 안 함" (maximum not used) in the result message
- If phone approval is not registered, [Save] is followed by the phone approval registration window (link and QR code)
  - Touch ID is not asked for again
  - Choosing [Later] moves on without registering
  - To register later, the user runs `lock.sh phone add`
  - The Lock tab shows a one-line registration status
- [Save] (toggle off): when the lock is in use, turns it off (keeping data) after a confirmation screen
  - Every value goes back to plaintext; items and sync connections are kept, and the phone approval registration is removed
  - When the lock is not in use, nothing changes
- [Reset keyring]: when Touch ID cannot unlock, deletes the encrypted items and sync connection info and resets (see "Keyring reset" below)
- "Settings…" in the menu bar also opens the Lock tab

### Usage

- While the lock is on, a Touch ID window opens automatically when a command that needs a value reaches a locked value
  - If approved, the command continues
- If Touch ID is unavailable (for example, the lid is closed), the user approves with Apple Watch or the login password
- Locks immediately on: sleep, screen lock, user switch, "Lock Now" in the menu bar, `lock.sh lock`
  - Restarting the Mac also locks it
- A locked resident program unlocks itself with Touch ID
  - The "잠금 해제…" (Unlock…) menu item and a command that requests a value open the same window
- When sync is connected, unlocking runs one pull in the background
  - Runs regardless of the pull interval; the command does not wait for it
- While locked, listing and the background pull do not show a Touch ID window
  - If sync is connected and auto sync is not turned off, "잠겨 있어 동기화를 건너뜀" (skipped sync because locked) is shown

| Command | Action |
|---|---|
| `scripts/lock.sh status` | Shows the lock state, when it will lock, and recent requests<br>While locked, shows why and when the keyring last locked |
| `scripts/lock.sh lock` | Locks immediately<br>When the lock is not in use, sets a temporary lock (use block) |
| `scripts/lock.sh unlock` | Shows the Touch ID window and unlocks (or releases the temporary lock) |
| `scripts/lock.sh unlock --phone` | Shows a phone fingerprint approval link and exits at once<br>Check the result with `lock.sh phone wait` |
| `scripts/lock.sh phone add` | Shows the phone approval registration window (link and QR code) after checking with Touch ID<br>If already registered, asks whether to register again<br>Runs only in front of the Mac screen |
| `scripts/lock.sh settings --phone --idle 6h` | Shows a phone approval link for changing the lock times and exits at once<br>The phone page shows the new values, and approving with the fingerprint saves them<br>`--idle` (after last use) · `--max` (maximum), times like `1d2h30m` · `6h` · `45m` · `0` (off) |
| `scripts/lock.sh phone remove` · `phone wait` | Removes the phone approval registration · waits for the result |

### Temporary lock (use block)

To stop agents and scripts from taking values out through the keyring while the user is away, the user asks "키링 잠가줘" (lock the keyring, `lock.sh lock`). When the lock is not in use, this sets a temporary lock.

- Values not encrypted
  - Only keyring commands are blocked; direct reads of the keychain (`security` command and so on) are not
  - To encrypt the values too, the user must turn on "Use lock" on the Lock tab
- Setting it needs no approval
  - Leaves only a marker file (`hold.json`) in the config folder and survives restarting the Mac
- While it is on, a command that needs a value shows a Touch ID window; if approved, the temporary lock is released and the command continues
  - If not approved, shows "키링이 임시 잠금(사용 차단) 상태입니다. Touch ID 로 승인한 뒤 다시 시도하십시오." (the keyring is on hold; approve with Touch ID, then try again) and exits with code 6
- `lock.sh unlock` also releases it
  - With phone approval registered (without the lock, `lock.sh phone add` registers it for the temporary lock), `lock.sh unlock --phone` also releases it. From an SSH session only phone approval can release it
- Listing and the setup window still work
  - Automatic pulls and automatic syncs are skipped
- Turning the lock on clears the temporary lock

### Lock-exempt items (for batch jobs)

Items used by unattended batch, cron and SSH jobs can be marked lock-exempt, so they are used without approval while the lock is in use.

- The user picks them with [Choose...] on the "Lock exempt" row of the Lock tab
  - The picker: a search field (name, user, website), a checkbox list (picked items first, scrolls when long) and an "N selected · M total" line
- Applies on [Save] on the Lock tab (Touch ID or the current PIN)
  - The picked items' values are stored unencrypted, and items no longer picked are encrypted again
- While locked, a command that uses only these items runs without approval
  - If another item is mixed in, approval is needed (exit code 6 if not granted)
- The designation is kept per device and is not synced
  - The values sync like any other item
  - The list is part of the lock settings' verification value (HMAC), so swapping in an edited list makes unlocking fail with "잠금 설정이 변조됨" (lock settings tampered)
- After a rename the new name is not lock-exempt
  - If needed, the user must pick it again
- The list shows "잠금 제외" (lock exempt) in a fifth column, and `lock.sh status` (Linux `keyring.js status`) shows "잠금 제외: N개 (names, ...)" (lock exempt: N (names, ...))
- These values are plaintext, so they can be read from the keychain and backups even while locked (the same protection as with the lock not in use)

### Using it in conversation

| Example request | Action |
|---|---|
| "키링 잠가줘" (lock the keyring) | Locks immediately<br>When the lock is not in use, sets a temporary lock (use block)<br>On Linux without the lock, shows "잠금을 쓰지 않습니다" (lock not in use) |
| "키링 잠금 상태 알려줘" (tell me the keyring lock state) | Reports the lock state, when it will lock, and recent requests |
| "키링 잠금 해제해줘" (unlock the keyring) | Shows the Touch ID window (the PIN screen on Linux) |
| "폰으로 키링 잠금 해제해줘" (unlock the keyring with my phone) | Passes a phone approval link into the conversation<br>Once the link is opened on the phone and approved with a fingerprint, the work continues (see "Remote unlock example" below) |
| "키링 잠금 6시간으로 늘려줘" (extend the keyring lock to 6 hours) | Passes a phone approval link that shows the values being changed<br>Approving with a fingerprint saves them |
| "배치에 쓰는 토큰은 잠겨 있어도 쓰게 해줘" (let the batch token work even while locked) | Points to "Lock exempt" [Choose...] on the setup Lock tab<br>The user picks the items in the window |
| "폰 승인 등록해줘" (register phone approval) | At the Mac, after Touch ID, shows the registration window (link and QR code) |
| "키링 잠금 켜줘" (turn on the keyring lock) | Opens the setup window on the Lock tab<br>The PIN and times are entered only in the window |

### Remote unlock example (away from the Mac)

Phone approval must be registered once at the Mac: right after turning the lock on, or for the temporary lock when the lock is not in use.

1. From the phone or a remote session, the user asks "폰으로 키링 잠금 해제해줘" (unlock the keyring with my phone)
2. The agent passes the approval link and ends its reply
3. The user opens the link on the phone and approves with a fingerprint
   - The approval page closes itself after 1 minute
4. The agent checks the result and continues the original work
   - For an agent that cannot wait in the background, the user must reply "승인함" (approved) in the conversation

### Lifetime rules

When time passes the keyring only locks; the resident program does not exit (since 3.11.0). The menu bar icon stays while locked, and the next request or "잠금 해제…" (Unlock…) in the menu unlocks it with Touch ID.

| Setting | Behavior |
|---|---|
| After last use | Locks once this time has passed since the last request |
| Maximum | Locks once this time has passed since unlocking, even while in use<br>Counted from each unlock |
| No maximum time (empty) | Locks 30 days (a real 30 days) after unlocking |

- The time rules do not apply while locked
- The resident program exits in these cases
  - "키링 끝내기" (Quit Keyring) is chosen
  - The lock is turned off or the keyring is reset
  - Logout or restart
  - A resident program started from an SSH session locks (see "Exit code 6" below)
  - A resident program of an earlier version locks (see "Resident program after an update" below)
- After it exits, the next request for a value shows the Touch ID window and starts the resident program again

### Resident program after an update

If an update or reinstall replaced or deleted the app, or a keyring command of a newer version requests a value, the running resident program is replaced with the new version.

- While unlocked: it keeps working and exits at the next lock
- While locked: the next request from a session with a screen ends the earlier version and starts the new one
  - The Touch ID window appears only once
  - Requests from SSH sessions do not replace it
- When updating from 3.10.0 or earlier: the earlier resident program is replaced at the next request after it locks
  - While unlocked, it still exits once the maximum time passes, as under the earlier rules
  - To replace it right away, the user must choose "키링 끝내기" (Quit Keyring) in the menu bar

### Exit code 6

- When the unlock is not granted (Touch ID cancelled, no response for 60 seconds, an SSH session that cannot show the window, a background run), the command prints "키링이 잠겨 있습니다. Touch ID 로 잠금 해제를 승인한 뒤 다시 시도하십시오." (the keyring is locked; approve the unlock with Touch ID, then try again) and exits with code 6
  - On an English OS it prints "The keyring is locked. Approve the unlock with Touch ID, then try again."
  - A session without a screen (SSH) gets no window on the Mac's screen even when a locked resident program exists
- If phone approval is registered, "폰 승인으로 열려면: lock.sh unlock --phone" (to unlock with phone approval: lock.sh unlock --phone) is shown on the next line too
- The agent reports the lock, asks for Touch ID approval, and runs the same command once more after approval
- Other programs can show a window that looks the same, so if a Touch ID window appears that the user did not ask for, the user must cancel it instead of approving
- A resident program started from an SSH session (for example after a phone approval unlock) exits when it locks instead of staying locked
  - Later requests at the Mac show the Touch ID window
  - `status` shows locked and the reason

### Menu bar

- While the resident program is running, the menu bar shows a key-ring icon
  - Filled while unlocked, outline while locked
  - On a macOS without the key-ring symbol, the `key.fill` and `key` symbols are used instead
  - Does not appear in the Dock
- The icon stays after locking and disappears when the resident program exits, for example after "키링 끝내기" (Quit Keyring) (see "Lifetime rules" above)
- Menu while unlocked: "잠금 해제됨 · N분 뒤 잠김" (unlocked, locks in N minutes), the 5 latest requests (name · program · time), "지금 잠그기" (Lock Now), "설정…" (Settings…), "키링 끝내기" (Quit Keyring)
- Menu while locked: "잠김 · <reason> <time>" (locked), "잠금 해제…" (Unlock…), recent requests, "설정…", "키링 끝내기"
- Hovering the mouse over the icon shows the remaining time down to the second ("잠금 해제됨 · 1시간 23분 45초 뒤 잠김", `Unlocked · locks in 1h 23m 45s` on an English OS)
  - The tooltip appears after 0.1 seconds and refreshes every second while the mouse stays
  - While locked it shows the same text as the first menu line
- Lock warning: when the next lock is 1 minute or less away, the icon blinks
  - The first menu line reads "잠금 해제됨 · N초 뒤 잠김" (unlocked, locks in N seconds)
  - If "Reduce motion" is on under Accessibility in System Settings, the icon turns orange instead of blinking
- During the warning, if the next lock comes from the time-after-last-use rule, the menu shows "계속 쓰기" (Keep Using)
  - Choosing it sets the last-use time to now and stops the warning
  - A lock from the maximum time cannot be postponed, so "계속 쓰기" is not shown
- Locks that cannot be predicted, such as sleep, screen lock and user switch, get no warning
- Recent requests do not show values
- Turning the lock off and keyring reset also end the resident program
  - From the command line, `scripts/mac/AgentKeyring.app/Contents/MacOS/keyring quit` ends it

### Moving to a new Mac

- The lock key cannot be taken out of the Secure Enclave, so it cannot move to another Mac
  - On a Mac where only the lock settings came along through a keychain restore or transfer, the Lock tab shows "이 Mac 에서 잠금 키를 쓸 수 없습니다" (the lock key cannot be used on this Mac) and encrypted items cannot be opened
  - On that Mac, a command that reads a value shows, without a Touch ID window, "The lock key cannot be used on this Mac (settings moved from another Mac). Set it up again with [Reset keyring] on the Lock tab of the setup window." (in Korean on a Korean OS) and exits with code 1
- Before moving, the user must sync the items with Bitwarden or a sync folder
  - On the new Mac, the user must run [Reset keyring], connect sync again to receive the items, and turn the lock on again
- Alternatively, turning the lock off on the old Mac (items return to plaintext) before moving also works

### Keyring reset

To keep the agent from running a reset, no reset command is provided; the reset runs only from [Reset keyring] on the setup window's Lock tab.

- Runs only after the user chooses [Reset] on the confirmation screen
  - Works without Touch ID and can run while locked
- If a sync is in progress, it does not reset and shows "동기화가 진행 중입니다" (a sync is in progress) with the path of `sync.lock`
  - If no sync is running, the user must delete the shown folder and run again
- If any item could not be read, it does not reset
  - The user must check keychain access and run again
- Steps
  1. Disconnects the Bitwarden and sync folder connections
     - This Mac's file in the folder is not deleted
  2. Deletes the encrypted items, the internal items of Bitwarden and folder sync (`KS_BW_*`, `KS_FOLDER_KEY`) and the lock settings (`KS_LOCK`, including the phone approval registration)
     - Unencrypted items remain
  3. Stops the resident program
- Reconnecting after the reset works as on Linux ([Lost PIN on Linux](linux.en.md#lost-pin))
  - Items that were in this Mac's old file left in the folder also come back, without deletion records
  - If the old file is corrupted or unreadable, a warning is shown
  - If the backup copy of the old file fails, nothing is overwritten
- Items that were not synced with Bitwarden or a sync folder cannot be recovered

### Protection and limits

- While locked, copying keychain items, backups or settings files yields only encrypted values
  - The master key can only be unwrapped with this Mac's Secure Enclave key, and every unwrap needs Touch ID (or Apple Watch, or login password) approval
- While unlocked, a program running with the same user's privileges can request values from the resident program
  - The lock does not stop this request
  - Check recent requests in the menu bar and with `lock.sh status`
- The resident program is signed with the hardened runtime (ad-hoc signature)
  - Whether this setting prevents another program from attaching a debugger to the resident program and reading its memory has not been measured (not measured)
- Sync rules for encrypted values (`ks1:`) are the same as on Linux ([Protection and limits on Linux](linux.en.md#protection-and-limits))
  - An item whose real password starts with `ks1:` is not synced and is used on this Mac only
- A Mac without Secure Enclave (an Intel Mac without a T2 chip) cannot use the lock
  - The Lock tab shows "이 Mac 은 Secure Enclave 가 없어 잠금을 사용할 수 없습니다." (this Mac has no Secure Enclave, so the lock cannot be used)
- A tmux or screen session started in the GUI session and attached over SSH shares the console security session, so a Touch ID window can appear on the Mac's screen
  - Only a person at the Mac can approve it
- If a locked resident program is force-killed (`kill -9`), `status` shows the previous lock reason, not "강제 종료됨" (killed)
- An already-locked resident program keeps the first lock reason
- The temporary lock (use block) only blocks keyring commands (see "Temporary lock (use block)" above)
  - A program running with the same user's privileges can also delete the marker file (`hold.json`)
- Lock-exempt values are plaintext (see "Lock-exempt items (for batch jobs)" above)
- A stale `sync.lock` whose holder process no longer exists is reclaimed automatically
- Screen lock and sleep lock the keyring at once, so unlocking locally and then using values over SSH works only while the Mac's screen stays unlocked
- Whether a resident program started from an SSH session receives the Mac's screen lock and sleep signals has not been checked (not measured)
  - If it does not, it exits only at the idle time or the maximum time
- The real behavior of Touch ID, a closed lid, sleep, user switch, the menu bar, SSH and restart is not covered by the automated tests and is checked by a person
