# agent-keyring User Manual

[한국어](README.md) | **English**

agent-keyring is a skill that lets AI agents use the usernames, passwords and tokens needed for login automation without exposing them in the conversation.

agent-keyring supports macOS, Windows and Linux. It applies to:

- Terminal: DB connections, API calls, git authentication
- Browser: filling the username/password fields on login pages
- Apps: running an app's login command, filling a login window

**Key features**

- **Values stay out of the conversation**: the AI reads only each item's name, username, website and notes
  - A secret value is passed as an environment variable to the single command that consumes it
- **Input window**: the user types new values directly into an input window
  - Values are never exchanged through the chat
- **OS store**: values live in the macOS Keychain, Windows Credential Manager or Linux Secret Service
  - Linux without Secret Service (including Termux): an encrypted file store
- **Sync (optional)**: Bitwarden keeps items in two-way sync across PCs and phones
  - Internal PCs without internet access: items exchanged through an encrypted sync folder
- **Lock (optional)**: stored values locked with Touch ID on macOS and a PIN on Linux
  - Away from the screen: unlock with fingerprint approval on the phone
  - Items used by batch jobs can be marked lock-exempt
- **Copy to clipboard**: a value the user pastes themselves goes to the clipboard instead of the conversation
  - The clipboard is cleared after 30 seconds
- **Import plaintext files**: moves secrets written in plaintext in `.env`, `.netrc`, `.pgpass` and similar files into the keyring
  - The user chooses whether to remove the originals and keep a backup
- **Supported agents**: Claude Code, Codex, Gemini CLI, Antigravity

## Contents

1. [How It Works](#1-how-it-works)
2. [Installation](#2-installation)
3. [Saving Items](#3-saving-items)
4. [Sync](#4-sync)
5. [Managing Items](#5-managing-items)
6. [Using It for Login Automation](#6-using-it-for-login-automation)
7. [Updates](#7-updates)
8. [Security and Limitations](#8-security-and-limitations)
9. [Troubleshooting](#9-troubleshooting)
10. [Changelog](#10-changelog)

## 1. How It Works

![How agent-keyring works: the AI agent reads only item information, and secret values go directly from the OS store to the automation command](images/how-it-works-en.svg)

The diagram shows how the request "List my repositories on GitHub" is handled.

Blue lines are the path of item information (name, username, website, notes); orange lines are the path of secret values.

Secret values go directly from the OS store to the automation command and never pass through the AI agent or the conversation.

- **Storage**: secret values stored in `keyring/<NAME>` items in the OS store (macOS Keychain, Windows Credential Manager, Linux Secret Service)
  - Linux without Secret Service (headless servers, etc.): an encrypted file store
  - Secret values never written to files or shell configuration
- **Priority**: the agent's and the tool's default authentication methods (browser password manager autofill, logged-in sessions, SSO, passkeys, `gh auth`, git credentials, SSH keys) used first
  - When the keyring is used: no default method exists or login fails, or the user asks to use the keyring
- **Selection**: the AI picks the item to use by reading only the name, username, website and notes in the list
- **Lookup**: the AI queries the list once with the target address and words describing the purpose
  - Items whose host matches shown first, ranked by address proximity (host, port, path) and word match (BM25)
  - Items with a different host shown separately as candidates; the AI does not send their values to the target address without the user's confirmation
  - Information about items unrelated to the task does not enter the conversation
- **Delivery**: secret values passed only to the single command that handles the input, as environment variables (`<NAME>_USER`, `<NAME>_PW`, `<NAME>_URL`)
  - The environment variables disappear when the command exits
- **Sync (optional)**: to use the same items on several PCs and phones, the user must connect sync
  - Bitwarden: the OS store and the Bitwarden vault kept in sync in both directions
  - Internal-network PCs that cannot reach the internet: items exchanged through encrypted files in a sync folder (section 4)

The AI decides only where to enter a value and which item to use, and never types secret values itself or writes them into tool arguments.

Secret values are entered by an automation program (an existing tool or a script written by the AI), and do not remain in logs or on the screen.

## 2. Installation

Please choose the method that matches your agent.

### Claude Code

```
/plugin marketplace add agent-place/marketplace
/plugin install agent-keyring@agent-place
```

### Codex

```
codex plugin marketplace add agent-place/marketplace
```

Please start Codex and install agent-keyring from the `/plugins` menu.

### Gemini CLI

```
gemini skills install https://github.com/agent-place/marketplace.git --path plugins/agent-keyring/skills/agent-keyring
```

### Antigravity

```
git clone https://github.com/agent-place/marketplace.git
agy plugin install marketplace/plugins/agent-keyring
```

### Linux

Install with whichever of the methods above matches your agent. The following tools are also required.

| Tool | Purpose | Install example |
|---|---|---|
| node 18 or later | Runs the keyring commands | Debian-based: `apt install nodejs` |
| secret-tool (optional) | Stores items in Secret Service | `apt install libsecret-tools`<br>Without it, the encrypted file store is used |

Input windows are shown as terminal screens (TUI). The keyring looks for a place to show them in this order: the terminal running the agent, tmux, a desktop terminal app.

If none is available, the agent tells the user a command to run in their own terminal.

- If the agent runs inside tmux, input windows appear in the same tmux window
- Bitwarden sync and folder sync need no additional tools
- Other features, such as importing from plaintext files and update notices, work the same as on macOS

#### PIN lock (optional)

On Linux (including Termux), stored passwords can be locked with a numeric PIN.

The lock is off by default. If it is not set up, every command works as before.

With the lock on, each item's password is encrypted with a per-device master key and stored.

The master key is held in the memory of the resident program only after the PIN is entered. When the configured time has passed, the resident program ends and the keyring is locked again.

Usernames, websites and notes are not encrypted, so the list can still be read while locked.

**Setup**

To set up the lock, please ask the agent "키링 잠금 켜줘" (turn on the keyring lock), or run `keyring.js setup` to open the setup window, then move to the Lock tab (←/→ on the tab row).

- Whether the lock is used: the user sets it with the "Use lock" (잠금 사용) toggle at the top of the Lock tab (Space)
  - The toggle takes effect only on [Save]
  - While off, the PIN and time fields are hidden
  - Turning it on fills the recommended values (15 minutes after last use, 4 hours maximum) when all time fields are empty
- Turning the lock on while it is not in use: PIN and Confirm PIN must be entered
- Lock in use: Current PIN must be entered
  - New PIN and Confirm new PIN only when changing the PIN
- Turning the lock off: the user must turn the toggle off while unlocked and [Save]
  - After a confirmation screen, every value is stored unencrypted again and the lock is no longer used
  - The phone approval registration is removed too
- [Forgot PIN]: resets the lock without the PIN when it is forgotten (see "Lost PIN" below)
  - Shown while the lock is in use
- Lock exempt: the user picks items to use without a PIN even while locked with [Choose...] (Enter) on the "Lock exempt" row (see "Lock-exempt items (for batch jobs)" in the macOS section below)
  - Applies on [Save] (current PIN)
- Phone approval: unlocking with the phone fingerprint where the PIN cannot be entered (agent commands over SSH, servers without a screen)
  - If phone approval is not registered, [Save] is followed by the registration screen (link and QR code)
  - Registered once the user opens it on the phone and approves with the fingerprint
  - Choosing [Later] (Esc) moves on without registering
  - To register later, the user runs `keyring.js phone add`
  - From the second device on, registration uses the same passkey
  - Once registered, a new PIN can be set without resetting when the PIN is forgotten (see "Lost PIN" below)
  - The Lock tab shows only a one-line registration status
- The Lock tab shows "If you lose the PIN, items that were never synced cannot be recovered."

Times are entered in days, hours and minutes fields.

| Field | Rule |
|---|---|
| After last use (마지막 사용 후) | Locks once this time has passed since the last request<br>If all fields are empty, it does not lock on inactivity |
| Maximum (최대 유지) | Locks once this time has passed since unlocking<br>If all fields are empty, 30 days |
| Limit | Each of the two groups totals 30 days or less<br>When first turning on the lock, at least one time field must be filled in |

**PIN rules**

- The PIN contains digits only
- 4 or more digits when Android Keystore is available (Termux with Termux:API), otherwise 8 or more
- After 10 wrong entries in a row, a 60-second wait before trying again
  - Each further wrong entry doubles the wait, up to 1 hour
- A wrong Current PIN on the Lock tab of the setup window counts toward the same total
- Forgotten PIN: see "Lost PIN" below
  - Items synced through Bitwarden or a sync folder remain in Bitwarden and on other devices

**Usage**

| Command | Action |
|---|---|
| `keyring.js unlock` | Shows the PIN screen<br>The PIN is accepted only on this screen, never from command arguments or environment variables |
| `keyring.js unlock --phone` | Shows a phone fingerprint approval link and exits at once<br>Check the result with `keyring.js phone wait`<br>Where the PIN screen cannot be shown, `keyring.js unlock` switches to this as well (when phone approval is registered) |
| `keyring.js phone add` | Shows the phone approval registration screen after checking the PIN<br>If already registered, it ends with exit code 3; with `--replace`, it removes the old registration and registers again |
| `keyring.js phone remove` | Removes the phone approval registration |
| `keyring.js lock` | Locks immediately |
| `keyring.js status` | Shows the lock state, when it will lock, recent requests, and whether Android Keystore is used<br>While locked, shows why and when the keyring last locked (e.g. "마지막 잠김: 미사용 시간 초과 (2026-12-22 09:30)" (last locked: inactivity timeout)) |

- While locked, commands that need a value print "키링이 잠겨 있습니다. keyring.js unlock 으로 PIN 을 입력하십시오." (the keyring is locked; enter the PIN with keyring.js unlock) and exit with code 6
  - If phone approval is registered, "폰 승인으로 열려면: keyring.js unlock --phone" (to unlock with phone approval: keyring.js unlock --phone) is shown too
  - The agent reports the lock, shows the PIN screen, and runs the same command once more after the keyring is unlocked
- Saving (`save`) exits with code 6 before the save window opens, and importing from plaintext files (`import apply`) before it reads the source files
- When a command the user runs directly in a terminal hits the lock, the PIN screen is shown, and the command runs once more after the keyring is unlocked
  - Cancelling the screen exits with code 6
  - Runs without a terminal, such as the agent or cron, do not ask for the PIN and exit with code 6
- Sync while locked prints a "실패:" (failed) line containing the same message and exits with code 6 (with Bitwarden, a sync folder, or both connected)
- While locked, listing does not start the automatic pull
  - If sync (Bitwarden or a sync folder) is connected and automatic sync is not turned off, it prints "잠겨 있어 동기화를 건너뜀" (skipped sync because locked)
  - Without a sync connection, this message does not appear
- When sync is connected, unlocking (`keyring.js unlock` or the PIN screen above) starts one pull in the background
  - Runs regardless of the pull interval; the command does not wait for it
  - The result is reported on the next list
- While unlocked, when less than 1 day remains until the maximum unlock time, the list output and `status` show "N시간 뒤 잠김" (locks in N hours)
  - Not shown while locked
- The unlocked state survives closing the SSH connection
  - Restarting the device locks the keyring
- If node has no built-in Argon2 (`crypto.argon2Sync`), checking the PIN takes a few seconds (about 3.1 seconds measured with node v24.4 on macOS; not measured on Termux)

**Termux**

- To use Android Keystore together with the PIN, install the Termux:API app (F-Droid) and run `pkg install termux-api` in Termux
  - Without them, the Lock tab shows an install recommendation and the PIN must have 8 or more digits
- Android may end background processes, for example through battery optimization; when the resident program ends, the keyring is locked
  - On a device that runs automated jobs: running `termux-wake-lock` and excluding Termux from battery optimization recommended
  - The Lock tab on Termux shows this advice as well
- When the resident program ends without recording a reason (Android cleaning up background processes, a device restart, etc.), `status` shows "마지막 잠김: 상주 프로그램이 강제 종료됨" (last locked: the resident process was killed)
- A lock set up with Android Keystore can also be unlocked from a shell reached over SSH
  - Unlocking waits up to 10 seconds for Keystore to respond
- Behavior on Termux (Keystore detection, background termination, cron jobs) not checked on a real device

**Protection and limits**

- While locked, copying the store files, configuration files or backups yields only encrypted values
- With Android Keystore, a Keystore signature is part of the key material
  - Files copied off the device are not enough to try PINs (assuming the Keystore key cannot leave the device; not checked on a real device)
- A program running on the device with the same user's privileges can request the Keystore signature itself and then try PINs
  - A 4-digit PIN can be exhausted in a short time (estimate)
  - The retry wait applies only to entries made through the keyring
- Without Keystore, a PIN of 8 or more digits and Argon2id (64 MiB) raise the cost of guessing
  - The time needed to guess not measured
- While unlocked, programs running with the same user's privileges can request values from the resident program
  - The lock does not prevent this
  - Check recent requests with `status`
- Other programs can show a screen that looks the same, so if an unlock screen appears that the user did not ask for, the user must cancel it without entering the PIN
- If `kernel.yama.ptrace_scope` is 0, other programs of the same user can read the resident program's memory
  - `status` shows a warning in that case
- Encrypted values (`ks1:`) never sent to Bitwarden or written to the sync folder
  - Sync exchanges the original values while the keyring is unlocked
- An item whose real password starts with `ks1:` cannot be told apart from an encrypted value, so it is not sent to Bitwarden or the sync folder ("암호화된 값은 보내지 않음: NAME" (encrypted values are not sent))
  - Such an item is used on this device only
- The lock for Windows (Windows Hello) is planned for a later stage and is not part of this version
  - For macOS, see "macOS Touch ID lock" below

**Lost PIN**

If phone approval is registered, a new PIN can be set without resetting.

On the Lock tab, leave Current PIN empty, enter New PIN and Confirm new PIN, and choose [Save]: the phone approval screen opens. Approving with the fingerprint on the phone keeps the items as they are and changes the PIN to the new one.

Otherwise, please reset with [Forgot PIN] on the Lock tab of the setup window, then get the items back through sync.

To keep the agent from running a reset, no reset command is provided; the reset runs only from the setup window.

- Runs only after the user chooses [Reset] on the confirmation screen
  - The button selected first is [Cancel]
- Works without the PIN or Android Keystore
  - Also runs while locked or after the Keystore key is lost
- If a sync is in progress, the reset does not run and shows "동기화가 진행 중입니다" (a sync is in progress) with the path of the sync lock folder (`sync.lock`)
  - Nothing is deleted
  - A lock left by a sync that was killed is reclaimed automatically when its holder process no longer exists (judged by the process number in `sync.lock/owner`; with no number, when the folder is older than 10 seconds)
  - A lock held by a live process is left as is
- Steps
  1. Disconnects Bitwarden and the sync folder (internal items, sync baseline, original modification time record, settings)
     - This device's file in the folder is not deleted
  2. Deletes the encrypted items, the Bitwarden and folder sync internal items (`KS_BW_*`, `KS_FOLDER_KEY`), the lock settings (`KS_LOCK`, including the phone approval registration) and the PIN failure record
     - Unencrypted items remain
     - However, an item whose real password starts with `ks1:` cannot be told apart from an encrypted value, so it is deleted too
  3. Stops the resident program
- Before disconnecting, the non-secret connection settings (Bitwarden server URL, client_id, device ID, vault folders to sync, sync folder path) are kept in the settings file (`reconnect` in `config.json`)
  - When reconnecting, those setup window fields are already filled, so the user enters only the client_secret, master password and sync password again
  - Reconnecting with the same server and client_id also restores the device ID and the vault folder choice
  - Each kept setting is removed once that side (Bitwarden or the sync folder) is reconnected
- When Bitwarden or the sync folder is reconnected in the setup window afterwards, the first sync brings the items back
  - Because the baseline was removed, the items deleted on this device are not deleted on other devices
- Reconnecting the sync folder also brings back the items in this device's previous file in the folder
  - The same holds when reconnecting under a different device name
  - If the previous file is damaged, a warning is shown and the sync goes on
  - Copied to `folder/reset-prev-<time>.keyring` in the config folder before being overwritten
  - If it was made with a different sync password, the user must enter that password on the Folder tab of the setup window and choose [Save] without [Disconnect], or move the file out of the folder, then sync again
- Disconnecting and then reconnecting deletes the items left in the previous file on other devices as well, so [Disconnect] on the Folder tab must not be used until the first sync after reconnecting has finished
- Items never synced through Bitwarden or a sync folder cannot be recovered

### macOS Touch ID lock (optional)

On macOS, saved passwords can be locked with Touch ID.

It is off by default, and while the lock is not set up, the output and behavior of every command are the same as in 3.3.0.

When the lock is set up, the password of each item is encrypted (`ks1:`, AES-256-GCM) with a per-device master key and stored in the keychain.

The master key is wrapped with a Secure Enclave key of this Mac. Once Touch ID approves, the resident program (`keyring`) keeps it in memory only.

The resident program is the app bundle `scripts/mac/AgentKeyring.app` (executable `Contents/MacOS/keyring`). Activity Monitor and the Touch ID window show its display name "키링" ("Agent Keyring" on an English OS).

Even when locked, the resident program and the menu bar icon stay, and only the master key is cleared from memory.

Usernames, websites and notes are not encrypted, so the list can still be read while locked.

**Setup**

To set up the lock, please ask the agent "키링 잠금 켜줘" (turn on the keyring lock), or open the setup window (`osascript -l JavaScript scripts/bw.js setup`) and go to the Lock tab.

The "Use lock" (잠금 사용) toggle at the top of the Lock tab sets whether the lock is used, and takes effect only on [Save].

While the toggle is off, the time fields cannot be edited. Turning it on fills the recommended values (15 minutes after last use, 4 hours maximum) when all time fields are empty; the values can be edited.

Times are entered in days, hours and minutes fields.

| Field | Rule |
|---|---|
| After last use (마지막 사용 후) | Locks once this time has passed since the last request<br>If all fields are empty, it does not lock on inactivity |
| Maximum (최대 유지) | Ends the keyring once this time has passed since unlocking ("Lifetime rules")<br>If all fields are empty, there is no maximum time |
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

**Usage**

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

**Temporary lock (use block)**

To stop agents and scripts from taking values out through the keyring while the user is away, the user asks "키링 잠가줘" (lock the keyring, `lock.sh lock`). When the lock is not in use, this sets a temporary lock.

- Values not encrypted
  - Only keyring commands are blocked; direct reads of the keychain (`security` command and so on) are not
  - To encrypt the values too, the user must turn on "Use lock" on the Lock tab
- Setting it needs no approval
  - Leaves only a marker file (`hold.json`) in the config folder and survives restarting the Mac
- While it is on, a command that needs a value shows a Touch ID window; if approved, the temporary lock is released and the command continues
  - If not approved, shows "키링이 임시 잠금(사용 차단) 상태입니다. Touch ID 로 승인한 뒤 다시 시도하십시오." (the keyring is on hold; approve with Touch ID, then try again) and exits with code 6
- `lock.sh unlock` also releases it
  - An SSH session or phone approval cannot release it
- Listing and the setup window still work
  - Automatic pulls and automatic syncs are skipped
- Turning the lock on clears the temporary lock

**Lock-exempt items (for batch jobs)**

Items used by unattended batch, cron and SSH jobs can be marked lock-exempt, so they are used without Touch ID or a PIN while the lock is in use (macOS, Linux).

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

**Using it in conversation**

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

**Remote unlock example (away from the Mac)**

Phone approval must be registered once at the Mac after turning the lock on.

1. From the phone or a remote session, the user asks "폰으로 키링 잠금 해제해줘" (unlock the keyring with my phone)
2. The agent passes the approval link and ends its reply
3. The user opens the link on the phone and approves with a fingerprint
   - The approval page closes itself after 1 minute
4. The agent checks the result and continues the original work
   - For an agent that cannot wait in the background, the user must reply "승인함" (approved) in the conversation

**Lifetime rules**

| Setting | When the time after last use passes | When it ends |
|---|---|---|
| Maximum time set | Locks<br>The resident program and the icon stay | Once the maximum time since the last unlock passes, exits even while locked<br>The icon disappears |
| No maximum time (empty) | Exits<br>The icon disappears | Even with continued use, exits 30 days after the last unlock |

- The maximum time is counted from each unlock
  - A maximum of 30 days is a real 30 days
- After it exits, the next request for a value shows the Touch ID window and starts the resident program again

**Exit code 6**

- When the unlock is not granted (Touch ID cancelled, no response for 60 seconds, an SSH session that cannot show the window, a background run), the command prints "키링이 잠겨 있습니다. Touch ID 로 잠금 해제를 승인한 뒤 다시 시도하십시오." (the keyring is locked; approve the unlock with Touch ID, then try again) and exits with code 6
  - On an English OS it prints "The keyring is locked. Approve the unlock with Touch ID, then try again."
  - A session without a screen (SSH) gets no window on the Mac's screen even when a locked resident program exists
- If phone approval is registered, "폰 승인으로 열려면: lock.sh unlock --phone" (to unlock with phone approval: lock.sh unlock --phone) is shown on the next line too
- The agent reports the lock, asks for Touch ID approval, and runs the same command once more after approval
- Other programs can show a window that looks the same, so if a Touch ID window appears that the user did not ask for, the user must cancel it instead of approving
- A resident program started from an SSH session (for example after a phone approval unlock) exits when it locks instead of staying locked
  - Later requests at the Mac show the Touch ID window
  - `status` shows locked and the reason

**Menu bar**

- While the resident program is running, the menu bar shows a key-ring icon
  - Filled while unlocked, outline while locked
  - On a macOS without the key-ring symbol, the `key.fill` and `key` symbols are used instead
  - Does not appear in the Dock
- The icon disappears: once the maximum time has passed (Lifetime rules above), or after "키링 끝내기" (Quit Keyring)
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

**Moving to a new Mac**

- The lock key cannot be taken out of the Secure Enclave, so it cannot move to another Mac
  - On a Mac where only the lock settings came along through a keychain restore or transfer, the Lock tab shows "이 Mac 에서 잠금 키를 쓸 수 없습니다" (the lock key cannot be used on this Mac) and encrypted items cannot be opened
  - On that Mac, a command that reads a value shows, without a Touch ID window, "The lock key cannot be used on this Mac (settings moved from another Mac). Set it up again with [Reset keyring] on the Lock tab of the setup window." (in Korean on a Korean OS) and exits with code 1
- Before moving, the user must sync the items with Bitwarden or a sync folder
  - On the new Mac, the user must run [Reset keyring], connect sync again to receive the items, and turn the lock on again
- Alternatively, turning the lock off on the old Mac (items return to plaintext) before moving also works

**Keyring reset**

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
- Reconnecting after the reset works as on Linux ("Lost PIN" in the Linux section above)
  - Items that were in this Mac's old file left in the folder also come back, without deletion records
  - If the old file is corrupted or unreadable, a warning is shown
  - If the backup copy of the old file fails, nothing is overwritten
- Items that were not synced with Bitwarden or a sync folder cannot be recovered

**Protection and limits**

- While locked, copying keychain items, backups or settings files yields only encrypted values
  - The master key can only be unwrapped with this Mac's Secure Enclave key, and every unwrap needs Touch ID (or Apple Watch, or login password) approval
- While unlocked, a program running with the same user's privileges can request values from the resident program
  - The lock does not stop this request
  - Check recent requests in the menu bar and with `lock.sh status`
- The resident program is signed with the hardened runtime (ad-hoc signature)
  - Whether this setting prevents another program from attaching a debugger to the resident program and reading its memory has not been measured (not measured)
- Sync rules for encrypted values (`ks1:`) are the same as on Linux ("Protection and limits" in the Linux section above)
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
- The Windows `sync.lock` is not yet reclaimed automatically
  - macOS and Linux reclaim a stale `sync.lock` whose holder process no longer exists
- Screen lock and sleep lock the keyring at once, so unlocking locally and then using values over SSH works only while the Mac's screen stays unlocked
- Whether a resident program started from an SSH session receives the Mac's screen lock and sleep signals has not been checked (not measured)
  - If it does not, it exits only at the idle time or the maximum time
- The real behavior of Touch ID, a closed lid, sleep, user switch, the menu bar, SSH and restart is not covered by the automated tests and is checked by a person

### Other agents (manual installation)

Please copy the repository's `plugins/agent-keyring/skills/agent-keyring` folder into the agent's skill folder (e.g. `~/.claude/skills/`, `~/.agents/skills/`).

For agents that do not support skill folders, please add the following sentence to the instruction file (AGENTS.md, etc.).

```
When login credentials or secret values are needed, read and follow <skill folder>/SKILL.md.
```

## 3. Saving Items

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

The input window looks different on each OS but has the same fields. All values in the screenshots below are examples.

**macOS (Windows has the same layout)**

<img src="images/save-macos-en.png" width="452" alt="macOS Save to Keyring window: Title, Username, Password, Website and Notes fields with Cancel and Save buttons">

**Linux (terminal screen)**

<img src="images/save-linux-en.png" width="640" alt="Linux Save to Keyring window: Title, Username, Password, Website and Notes fields shown on a terminal screen">

### 3.1 Importing from plaintext files

To move secret values stored in plaintext in `.env`, `~/.netrc`, `~/.pgpass`, `~/.aws/credentials` and `~/.git-credentials` into keyring items, please ask the agent something like "Move the .env secrets to the keyring".

- The agent shows a list of values that can be moved (suggested name, username, website, source, value length)
  - Values are not shown
- The user chooses which values to move, the item names, whether to delete the originals, and whether to keep a backup
- A script saves the values from the file directly into the store
  - Values do not pass through the agent
- If the originals are deleted, the line in `.env` is turned into a comment; in other files only that value is removed
- The backup file (`<file>.bak-agent-keyring`) keeps the original values
  - The user must delete it after checking

## 4. Sync

Sync is optional. Without it, the keyring uses only the PC's OS store.

There are two sync targets; either one or both can be connected.

| Target | For | How items are exchanged |
|---|---|---|
| Bitwarden | PCs, phones and browsers with internet access | Kept in sync in both directions with the `keyring` folder of the Bitwarden vault |
| Sync folder | Internal-network (development network) PCs without internet access | Each device writes an encrypted file (`<device name>.keyring`) to the folder<br>The user carries the files to the other PCs' folders |

An internet-connected PC with both Bitwarden and a sync folder connected bridges the two targets. Values changed on an internal-network PC reach Bitwarden and the phone through that PC.

```
[Phone/browser] -- Bitwarden -- [Internet PC] -- sync folder --(user copies files)-- sync folder -- [Internal-network PC]
```

Items are always read from and written to the OS store, so items can be saved, looked up and used offline, and changes are applied at the next sync.

### 4.1 Setup

The setup window opens when the agent is asked "Set up the keyring", "Connect Bitwarden" or "Connect folder sync", or with the gear button at the top right of the save window.

The setup window has a Bitwarden tab and a Folder tab. On a PC connected only to a sync folder, the Folder tab opens first; otherwise the Bitwarden tab opens first.

Once Bitwarden is connected, the bottom of the Bitwarden tab shows `Sync folders` [Choose...]. The Bitwarden folders to sync are picked with this button, and the choice is saved right away (4.4).

- [Save] saves and connects the current tab only
- [Disconnect] appears only on a connected tab (4.8)
- Password fields on a connected tab are empty
  - To keep the passwords, the user must save with them empty (only the other fields are updated)

**macOS, Bitwarden tab (Windows has the same layout)**

<img src="images/setup-macos-en.png" width="580" alt="Bitwarden tab of the macOS Keyring Sync window: Bitwarden and Folder tab buttons at the top, the "View API key in the Bitwarden web vault (Settings > Security > Keys)" link, Server URL, client_id, client_secret and Master password fields, last sync time, and Disconnect, Close and Save buttons">

**macOS, Folder tab (Windows has the same layout)**

<img src="images/setup-macos-folder-en.png" width="580" alt="Folder tab of the macOS Keyring Sync window: Bitwarden and Folder tab buttons at the top, Folder field with a Choose... button, Device name, Sync password and Confirm password fields, connection status, and Close and Save buttons">

**Linux, Bitwarden tab (terminal screen)**

<img src="images/setup-linux-en.png" width="640" alt="Bitwarden tab of the Linux Keyring Sync window: Bitwarden and Folder tab header at the top of the terminal screen, the "View API key in the Bitwarden web vault (Settings > Security > Keys)" link, Server URL, client_id, client_secret and Master password fields, and Save, Close and Disconnect buttons">

**Linux, Folder tab (terminal screen)**

<img src="images/setup-linux-folder-en.png" width="640" alt="Folder tab of the Linux Keyring Sync window: Bitwarden and Folder tab header at the top of the terminal screen, Folder, Device name, Sync password and Confirm password fields, connection status, and Save and Close buttons">

On the Linux screen, the left and right arrow keys switch tabs while the cursor is on the tab header.

Setup works without the official `bw` CLI. macOS and Windows need no Node.js install, and Linux needs no tools beyond the node used for the keyring commands (Linux under Installation above).

When setup is complete, the following values are stored on the PC. The configuration folder is `~/.config/agent-keyring/` on macOS and Linux, and `%APPDATA%\agent-keyring\` on Windows.

| Stored value | Location | Description |
|---|---|---|
| Personal API key (client_id, client_secret) | `keyring/KS_BW_API` item in the OS store | Used to log in to Bitwarden |
| Vault decryption key | `keyring/KS_BW_KEY` item in the OS store | The key unlocked once with the master password<br>Used to decrypt vault items during sync<br>The master password itself is not stored |
| Login token | `keyring/KS_BW_TOKEN` item in the OS store | Reused until it expires |
| Folder key | `keyring/KS_FOLDER_KEY` item in the OS store | The key that encrypts folder files<br>The sync password itself is not stored |
| Server URL, other folders to receive (4.4) | `config.json` in the configuration folder (`bitwarden` section) | |
| Folder path, device name, device ID | `config.json` in the configuration folder (`folder` section) | The device ID remains after disconnecting (4.8) |
| Copy of items received from Bitwarden | `bitwarden/vault.json` in the configuration folder | Stored still encrypted<br>No plaintext values |
| Last Bitwarden sync record | `bitwarden/base.json` in the configuration folder | Records each item's ID, modification time and value hash<br>Used at the next sync to tell which side changed<br>No plaintext values |
| Original modification time record | `orig.json` in the configuration folder | For each item that sync wrote to the OS store, the OS store modification time and the value's original modification time<br>Used to resolve conflicts (4.3)<br>No plaintext values |
| Folder sync records | `folder/` in the configuration folder | `lock.json` (folder key wrapped with the password), `self.keyring` (copy of this PC's file), `base/<device ID>.json` (last merge baseline per device file, value hashes), `last-in` (modification time and size of the folder files last read)<br>No plaintext values |

### 4.2 Running sync

Once sync is connected, later syncs run without being asked (automatic sync and automatic receive below). To sync right away, please ask the agent "Sync the keyring".

One sync runs in this order; steps for targets that are not connected are skipped.

1. Folder receive: applies changes from other devices' files in the sync folder to the OS store
2. Bitwarden sync: syncs the OS store and the Bitwarden vault in both directions
3. Folder write: writes this PC's file from the state of the OS store

Because of this order, a change from an internal-network PC reaches Bitwarden in a single sync, and a change from Bitwarden reaches this PC's file.

- **Automatic sync**: after each save, field edit, rename or delete, sync runs to completion and the result is shown
- **Automatic receive (Bitwarden)**: when the keyring list is queried and the last sync is more than a day old, sync runs first
  - When the item being looked for is not found and the last sync is more than an hour old, sync runs and the lookup is repeated
- **Automatic receive (sync folder)**: when the keyring list is queried and another device's file in the folder is new or changed (modification time, size), sync runs first regardless of the interval
  - A PC connected only to a sync folder does not sync when there are no new files
- If the sync triggered by automatic receive does not finish within 15 seconds, the list is shown first and sync finishes in the background
- **Notices**: if sync fails, the agent reports it at the next list query
  - Results are recorded in `last-sync.log` in the configuration folder
- To disable automatic sync and automatic receive, `"autoSync": false` must be added to `config.json` in the configuration folder (4.1)

On a PC with both Bitwarden and a sync folder connected, the Bitwarden summary line is followed by a `폴더 받기: 받음 N, 지움 N, 충돌 N` line (folder receive: received N, deleted N, conflicts N). On a PC connected only to Bitwarden, the folder line does not appear.

Example output on a PC connected only to a sync folder (actual macOS output):

```
동기화했습니다: 받음 2, 키체인에서 지움 1, 충돌 1, 실패 0 (항목 2개)
충돌: DEV_DB 양쪽에서 바뀌어 최근 수정(dev-server-1)을 남겼습니다
폴더 ~/agent-keyring
  MacBook-Pro.keyring    12-17 01:06 (이 PC)
  dev-server-1.keyring   12-17 01:06
```

In English, the first two lines read "Synced: received 2, deleted from Keychain 1, conflicts 1, failed 0 (2 items)" and "Conflict: DEV_DB changed on both sides; kept the most recent edit (dev-server-1)".

Under the `폴더` (folder) line, the device files in the folder are listed. The time is when each file was written, and the file this PC writes is marked `(이 PC)` (this PC).

There is no separate PC approval step for adding a new PC. Please install the skill on it and either set it up with the same Bitwarden account or connect the same sync folder following the steps in 4.5.

### 4.3 Sync rules

For each sync target (Bitwarden, each device file in the folder), each PC keeps the state at which they were last in sync (the baseline) and reconciles changes made on either side since then. No source has a fixed priority; the side that changed since the baseline wins.

| Situation | Result |
|---|---|
| Item added or changed on one side only | Applied to the other side |
| Item changed differently on both sides | The value with the more recent original modification time is kept (`충돌:` (conflict) line)<br>The losing value remains in Bitwarden's password history and in the folder file's previous-value history (4.7) |
| Item deleted on one side and unchanged on the other | Deleted on both sides<br>In Bitwarden it moves to the trash and can be restored within 30 days |
| Item deleted on one side and changed on the other | The changed value is kept |
| Several items with the same name in the Bitwarden `keyring` folder | Not synced; a notice is shown<br>The user must keep only one in the Bitwarden app |
| Item listed in the OS store whose value cannot be read (locked store, access denied, etc.) | Not treated as deleted<br>Not received, uploaded or deleted, and reported on a `실패:` (failed) line<br>The folder file keeps its previous content |
| The OS store item list itself cannot be read | The whole sync run is skipped and reported on a `실패:` (failed) line |

- The original modification time is when the value was actually edited
  - Writing a value to the OS store during sync also changes the OS store's modification time, so values written by sync are compared using the original modification time recorded in `orig.json` in the configuration folder
- Bitwarden item names use the `keyring/<NAME>` format
  - Items that do not follow the naming rule are not synced, and their count is reported
- The keyring handles only the username, password, first URI and notes
  - TOTP, additional URIs, custom fields and attachments are not synced, and are left intact when the keyring edits an item
- If verification of the server ciphertext fails, sync stops and the values in the OS store are not changed

### 4.4 Other folders (read-only)

When other Bitwarden folders (e.g. a team shared folder `Work`) are chosen with `Sync folders` [Choose...] on the setup window's Bitwarden tab, the items in those folders are only downloaded from Bitwarden to the OS store.

- The item name is made by converting the Bitwarden item name to uppercase and `_` (`github.com` -> `GITHUB_COM`)
  - If it collides with an item in the `keyring` folder, `_2`, `_3` is appended
- To edit a value, the user must edit it in the Bitwarden app
  - Values edited in the OS store are reverted to the Bitwarden value at the next sync
- Deselecting a folder deletes its copies from the OS store
- Read-only copies are not written to sync folder files
  - Only items in the personal `keyring` folder are carried to the internal network
- A name once received as a read-only copy stays excluded from folder files until that item is deleted from the OS store
  - The exclusion remains even after disconnecting Bitwarden
- Renaming a copy makes the item under the new name a regular item, sent to the folder file and the Bitwarden `keyring` folder
- If a received copy stays in the OS store after its folder is deselected or after the sync baseline (`base.json`) is lost, the copy is still not uploaded to the personal `keyring` folder (`읽기 전용 사본이라 Bitwarden keyring 폴더에 올리지 않았습니다:` line, "not uploaded to the Bitwarden keyring folder because it is a read-only copy")
  - The user must delete copies no longer needed from the OS store

### 4.5 Connecting folder sync

Please fill in the following fields on the Folder tab of the setup window and click [Save].

| Field | What to enter |
|---|---|
| Folder | Path of the sync folder<br>The default is `~/agent-keyring` (Windows: `%USERPROFILE%\agent-keyring`); if the folder does not exist, it is created on save |
| Device name | Used as this PC's file name (`<device name>.keyring`)<br>Pre-filled with the computer name<br>Characters other than letters, digits, `.`, `_` and `-` become `_` in the file name |
| Sync password | At least 12 characters<br>Used to wrap the folder key |
| Confirm password | Shown only when the folder has no `.keyring` files<br>The first PC to connect sets a new sync password |

If the folder contains other devices' files, the sync password is verified against them. If a file with the same name belongs to another device, a prompt asks for a different device name.

If a PC connects with an empty folder, a new folder key is created even with the same sync password, and the two PCs skip each other's files. So from the second PC on, please copy the first PC's file into that PC's sync folder before connecting.

If a PC has already connected with an empty folder (`다른 동기화 암호로 만든 파일을 건너뛰었습니다:` line, "skipped a file made with a different sync password"), please disconnect the PC that connected later with "Also delete this PC's file from the folder" selected (4.8), copy the first PC's file, and connect again.

Connecting runs the first sync. The following output is from first connecting an internet-connected PC (`MacBook-Pro`), then connecting an internal-network PC (`dev-server-1`) after copying that file to it (actual macOS output).

```
폴더 동기화를 연결했습니다: ~/agent-keyring (기기 이름 MacBook-Pro, 새 동기화 암호)
동기화했습니다: 받음 0, 키체인에서 지움 0, 충돌 0, 실패 0 (항목 2개)
폴더 ~/agent-keyring
  MacBook-Pro.keyring   12-17 01:05 (이 PC)
```

```
폴더 동기화를 연결했습니다: ~/agent-keyring (기기 이름 dev-server-1, 폴더에 있는 파일의 동기화 암호)
동기화했습니다: 받음 2, 키체인에서 지움 0, 충돌 0, 실패 0 (항목 2개)
폴더 ~/agent-keyring
  MacBook-Pro.keyring    12-17 01:05
  dev-server-1.keyring   12-17 01:05 (이 PC)
```

In English: the first line reads "Connected folder sync: ~/agent-keyring (device name MacBook-Pro, new sync password)" and, on the second PC, "(device name dev-server-1, sync password of the files in the folder)". The remaining lines are the sync summary and folder file list described in 4.2.

A connected PC keeps the folder key in the OS store, so the sync password is entered only when connecting a new PC.

Keeping the sync password as an item in Bitwarden is recommended.

### 4.6 Moving files

The keyring only reads and writes files inside the folder; the user carries files between PCs by USB, a network transfer system, a file sync program and so on.

- Each PC writes only its own file (`<device name>.keyring`)
  - Other devices' files are only read
- To deliver changes to another PC, the user must copy this PC's file into that PC's sync folder
  - When copying, the older file with the same name is overwritten
- The receiving PC merges new or changed files automatically when the keyring list is queried (see "Automatic receive (sync folder)" above)
- A file missing from the folder, or a folder that cannot be accessed, is not treated as deletion
  - Only merging of that file is skipped

Example: using a value saved on an internet-connected PC on an internal-network PC.

1. The user saves the item on the internet-connected PC
   - Automatic sync sends it to Bitwarden and updates `MacBook-Pro.keyring`
2. The user copies `MacBook-Pro.keyring` into the internal-network PC's sync folder
3. When the keyring list is queried on the internal-network PC, the keyring merges first and then shows the list

To bring a value edited on the internal-network PC to the phone, please copy `dev-server-1.keyring` into the internet-connected PC's sync folder. The next sync on the internet-connected PC applies the value to both the OS store and Bitwarden.

### 4.7 Folder sync rules

The rules in 4.3 also apply to the sync folder. The following rules apply only to the folder.

| Situation | Result |
|---|---|
| Value that lost a conflict | Up to the five most recent are kept in the folder file's per-item previous-value history (password, username)<br>On a PC also connected to Bitwarden, a losing Bitwarden value is also kept in Bitwarden's password history |
| Deleted item | A deletion record (name, deletion time) is kept in the file<br>The receiving PC deletes its item if it has not changed since the baseline, and keeps it if it has<br>Deletion records are removed after 90 days |
| File older than the last merged file (lower write sequence number) | The whole file is skipped (`오래된 파일을 건너뛰었습니다:` line, "skipped an outdated file") |
| File whose content is the same as at the last merge | Treated as unchanged |
| Unreadable file (including a file whose body has the wrong format) | Skipped; the remaining files are merged (`손상된 파일을 건너뛰었습니다:` line, "skipped a corrupted file") |
| File made with a different sync password | Skipped; the remaining files are merged (`다른 동기화 암호로 만든 파일을 건너뛰었습니다:` line, "skipped a file made with a different sync password")<br>The device name on this line cannot be verified, so line breaks and control characters are removed and at most 64 characters are shown |
| Another device's file whose device name differs only in letter case | Treated as the same name, and the connection is refused (so that files do not overwrite each other on case-insensitive USB, macOS and Windows file systems) |
| File written with this PC's device ID under a different file name | Treated as this PC's file and not merged |
| Internal items (`KS_`) and items that do not follow the naming rule in another device's file | Not received |
| Item name in another device's file collides with a read-only copy (4.4) on this PC | The copy is not overwritten (`이름이 겹쳐 받지 않았습니다:` line, "not received because the name collides") |

The following output is from a folder that contains an outdated file, a corrupted file and a file made with a different sync password (actual macOS output).

```
동기화했습니다: 받음 0, 키체인에서 지움 0, 충돌 0, 실패 0 (항목 3개)
손상된 파일을 건너뛰었습니다: broken.keyring
오래된 파일을 건너뛰었습니다: dev-server-1
다른 동기화 암호로 만든 파일을 건너뛰었습니다: other-pc
폴더 ~/agent-keyring
  MacBook-Pro.keyring    12-17 01:05 (이 PC)
  broken.keyring         12-17 01:05
  dev-server-1.keyring   12-17 01:05
  other-pc.keyring       12-17 01:05
```

Folder files are encrypted with the folder key (AES-256-GCM). The file header keeps, in plaintext, the format version, device ID, device name, write time, sequence number and the folder key wrapped with the sync password; item names and values are not in the header.

### 4.8 Disconnecting

To disconnect, please open the tab of the target in the setup window and click [Disconnect], or ask the agent "Disconnect Bitwarden" or "Disconnect folder sync". Each target is disconnected separately.

**Bitwarden**

- Deletes this PC's internal items (API key, user key, access token), the vault copy, the sync baseline and the Bitwarden section of the configuration
- Items in the OS store and in the Bitwarden vault are kept
- To stop the API key from being usable, the user must rotate the API key in the Bitwarden web vault

**Sync folder**

- Deletes this PC's folder key (`keyring/KS_FOLDER_KEY`), the merge baselines and the folder path in the configuration
- Items in the OS store and files in the folder are kept
  - To delete this PC's file as well, the user must select "Also delete this PC's file from the folder" in the disconnect confirmation window (default: keep)
- The device ID and device name remain in the configuration
  - When the same PC reconnects, it uses the same device ID, so an old file left in the folder is recognized as this PC's file

A PC with both targets disconnected uses only the OS store, without sync.

### 4.9 Lost sync password

Changing the sync password is not supported, so if the sync password is lost or needs changing, please reconnect as follows.

1. Disconnect folder sync on every PC
   - Items remain in each PC's OS store
2. Pick an empty folder and connect one PC with a new sync password
3. Copy that PC's file into the other PCs' sync folders, then connect them with the same sync password
   - The first merge combines the items of every PC

If files made with the old sync password remain in the folder, the `다른 동기화 암호로 만든 파일을 건너뛰었습니다:` line ("skipped a file made with a different sync password") is shown; please delete those files.

### 4.10 Known limitations and performance

- Bitwarden has no field to carry the original modification time
  - If there are two or more internet-connected PCs and values received through Bitwarden conflict, their time is taken as the time they were sent to Bitwarden
- Modification times in macOS Keychain and Windows Credential Manager have one-second resolution
  - If the user edits an item within the same second that sync wrote it, the edit is treated as the value sync wrote
- Conflicts are resolved by original modification time
  - If an internal-network PC's clock is far off, a value that was actually edited later can lose
  - The losing value is kept in the previous-value history
- Bitwarden accepts only about 3,690 bytes of plaintext in the password field (5,000 characters after encryption)
  - Longer passwords are split: the first 3,000 bytes go into the password field and the rest into hidden custom fields (`keyring-pw-2`, etc.), and this is noted at the end of the Bitwarden notes (up to 60,000 bytes)
  - Other PCs join the parts when receiving
  - On phones and in the web vault, the full value cannot be copied in one step
- Usernames are accepted only up to about 690 bytes (1,000 characters after encryption)
  - Items exceeding this, and passwords over 60,000 bytes, are not sent to Bitwarden and stay only in the OS store and the sync folder
  - The sync output shows a `Bitwarden 한도를 넘어 올리지 않았습니다:` line ("not uploaded because it exceeds Bitwarden's limit"), which is not counted as a failure
- On Windows, files are written to a temporary file and then swapped in
  - On some USB and network file systems that do not support the swap, the file is overwritten instead, and in that case the replacement is not atomic

Sync times are as follows (measured on macOS with 24 items against a Vaultwarden test server on the same PC; average of 6 syncs with no changes).

| Connection | Sync time |
|---|---|
| Bitwarden only | about 2.9 s |
| Bitwarden + sync folder | about 3.2 s |
| Sync folder only | about 2.8 s |

Adding a sync folder adds about 0.3 seconds. The folder step processes only local files, so its added time does not depend on the server.

Syncing with the official Bitwarden server (`vault.bitwarden.com`) takes longer by the network round-trip time (not measured). Sync times on Windows and Linux have not been measured.

### 4.11 Migrating from 2.x sync

Since 3.0.0, the age-encryption-based sync via git, Google Drive and iCloud Drive, PC approval and GitHub login are no longer supported.

The sync folder in 3.1.0 uses a different file format from 2.x folder sync and does not read the old file (`secrets.json.age`).

To migrate from the old sync, please follow these steps.

1. Update every PC to 3.0.0 or later
   - Items in each PC's OS store are kept
2. On each PC, set up Bitwarden or connect a sync folder, and sync
   - The first sync combines the PC's items with the items in the sync target
3. After every PC has synced, delete the old sync repository or folder (`secrets.json.age`, `recipients.txt`)
   - The old internal items (`keyring/KS_AGE_KEY`, `KS_GH_TOKEN`, `KS_GIT_TOKEN`) can also be deleted

## 5. Managing Items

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

**Copy to clipboard**

To paste a value into another app or a phone directly, the user asks for a clipboard copy. Even a request such as "show me the password" puts the value on the clipboard instead of showing it in the conversation.

- The value goes straight from the store to the clipboard and does not remain in the AI's conversation or output
- The clipboard is cleared after 30 seconds
  - Not cleared if something else was copied in the meantime
  - The clearing time can be set, as in "clear it after 1 minute" (up to 10 minutes, 0 = never clear)
- If the keyring is locked, the user's Touch ID (PIN on Linux) approval is needed before copying
  - Lock-exempt items are copied without approval
- Because the clipboard of an SSH session is on the remote device, where the value cannot be pasted, sessions connected over SSH do not copy
- Run directly: macOS `scripts/copy.sh NAME[:PW|USER] [--clear seconds]`, Linux `keyring.js copy NAME[:PW|USER] [--clear seconds]`, Windows `kc.ps1 copy NAME[:PW|USER] [-Clear seconds]`
- On Linux, the user must install a clipboard tool
  - Termux: `pkg install termux-api` and the Termux:API app; desktops: `wl-clipboard` (Wayland) or `xclip` or `xsel` (X11)

## 6. Using It for Login Automation

Please ask for the task you want done.

The agent tries the tool's default authentication method first; if that does not log in, it says so in one line and switches to the keyring (How It Works above).

| Example request | What the agent does |
|---|---|
| "List my repositories on GitHub" | Uses the `gh` login first<br>If not logged in, passes the `GITHUB` password (token) to a single API call command |
| "List the tables in the dev DB" | Checks the restriction in the notes (read-only), then passes the item to the DB client command |
| "Log in to the company portal" | Uses an existing session and autofill from the Bitwarden extension installed in the browser (or the built-in password manager) first<br>If the automation browser does not sync with the everyday browser, installs the Bitwarden extension separately in that profile<br>If that does not log in, checks that the site matches the address in the Website field, and a browser automation tool or script fills in the username and password fields |
| "Log in to this app" | Checks that the login window is in front<br>The app's login command or an input automation script enters the values |

### 6.1 Choosing fields to pass

The fields passed to a command can be specified; fields that are not specified (especially the password) are not read from the store.

| Spec | Environment variables passed |
|---|---|
| `GITHUB` | `GITHUB_USER`, `GITHUB_PW`, `GITHUB_URL` (default) |
| `GITHUB:PW` | `GITHUB_PW` |
| `GITHUB,DB:USER+PW` | `GITHUB_USER`, `GITHUB_PW`, `GITHUB_URL`, `DB_USER`, `DB_PW` |

### 6.2 Running directly in a terminal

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

## 7. Updates

| Installed with | How to update |
|---|---|
| Claude Code | When the new-version notice asks whether to update, the user agrees<br>The agent upgrades with the `claude plugin` command, and the update takes effect after restarting Claude Code<br>If it cannot upgrade automatically, refresh agent-place under Marketplaces in the `/plugin` menu, then update agent-keyring |
| Codex | Run `codex plugin marketplace upgrade agent-place`, then update from `/plugins` |
| Antigravity | Run `git pull` in the cloned repository, then run `agy plugin install` again |
| Gemini CLI, manual installation | Ask the agent "Update the keyring skill"<br>The previous version is backed up outside the skill folder |

- New versions checked once a week when the keyring list is queried
  - If there is something to report, the agent finishes the current task first and then reports the changes and any action needed
- To check immediately, ask the agent "Check for keyring updates"
- Saved items and settings are kept after updating
- For the Claude Code plugin, the previous version's folder in the plugin cache is deleted the first time the keyring list is viewed with the new version
  - If a session using the previous version is still running, that folder is deleted after the session ends

## 8. Security and Limitations

**Security**

- Host restriction (values are sent only to the website's host) and not printing values are instructions in the skill and are not technically enforced
  - Limiting delivery to a single command and the selected fields reduces the impact
- The OS store is unlocked when the user logs in
  - While it is unlocked, programs running with the same user's privileges can read items
- Values passed to a command can be read by that command and its child processes
  - The user must give tokens only the minimum permissions needed
- Bitwarden sync logs in with a personal API key, so it bypasses Bitwarden's two-step login
  - The user key that decrypts the vault is kept in the OS store
  - The OS store of a PC with the keyring installed therefore becomes a means of access to the whole Bitwarden vault
- If a PC is lost, the user must rotate the API key in the Bitwarden web vault and, if needed, rotate the account encryption key
- Updates download the latest version from GitHub without signature verification
- Backup files created when importing from plaintext files keep the original values in plaintext (3.1)
- Anyone who has both a sync folder file and the sync password can read every item in the file
  - The user must choose a sync password not used anywhere else, and carry files only through locations that only the user can access
- A PC connected to a sync folder keeps the folder key in the OS store
  - That PC's OS store therefore becomes a means of access to all folder files
- The Linux encrypted file store keeps its encryption key file in the same user folder
  - Programs running with the same user's privileges can read items; only store files copied without the key file are protected
- On Linux, with the PIN lock set up, copying the store together with the key file while locked yields only encrypted values
  - Its effect and limits are described under the PIN lock in section 2 "Linux"
- A value copied to the clipboard can be read by other apps of the same user until it is cleared
  - macOS keeps it on this Mac only (not Universal Clipboard) and adds the exclusion marker for clipboard history apps (`org.nspasteboard.ConcealedType`)
  - Windows keeps it out of clipboard history (Win+V) and cloud clipboard
  - On Android it may stay in the keyboard app's clipboard history (Samsung Keyboard, Gboard) (not checked on a device)
- On macOS, with the Touch ID lock set up, copying keychain items while locked yields only encrypted values
  - Its effect and limits are described under "macOS Touch ID lock" in section 2

**Limitations**

- Username, Website and Notes cannot contain line breaks
- Sync works per item
  - If different fields of the same item are edited on both sides, the whole item from the more recently edited side is kept
- Conflicts are resolved by original modification time
  - Limits of conflict resolution, such as PC clock differences, are described in 4.10
- Bitwarden sync handles only items in the personal vault
  - Organization items are not synced

## 9. Troubleshooting

| Symptom | Action |
|---|---|
| A command exits with code 44 | The item does not exist, or the name or field spec is wrong<br>Check the name with "Show the keyring list" |
| Sync stops with "잠금 해제가 필요합니다" (unlock required) or "사용자 키로 금고를 풀지 못했습니다" (could not unlock the vault with the user key) | The account encryption key was rotated<br>Enter the master password again in the setup window |
| Sync stops with "Bitwarden 로그인에 실패했습니다" (Bitwarden login failed) | The API key changed or was entered incorrectly<br>Enter the new API key in the setup window |
| Sync ends with "Bitwarden 서버에 연결하지 못했습니다" (could not connect to the Bitwarden server) (exit code 2) | Offline<br>Items can still be used from the OS store, and changes are applied when syncing after reconnecting |
| Sync output shows "폴더에 접근할 수 없습니다" (cannot access the folder) | The sync folder path does not exist, or the USB drive or similar is not connected<br>Only folder sync is skipped; Bitwarden sync still runs<br>Connect the folder and sync again |
| Sync output shows "다른 동기화 암호로 만든 파일을 건너뛰었습니다" (skipped a file made with a different sync password) | The PC that wrote that file is connected with a different folder key from this PC (it connected with a different sync password, or with the same password but an empty folder)<br>If it is an old file, delete it; otherwise disconnect that PC and reconnect it following the steps in 4.5 |
| Sync output shows "값을 읽지 못해 동기화하지 않은 항목" (items not synced because their values could not be read) or "항목 목록을 읽지 못해 동기화하지 않았습니다" (not synced because the item list could not be read) | The OS store is locked or items cannot be accessed (locked macOS Keychain, locked Linux Secret Service collection, Windows SSH key logon session where Credential Manager is unavailable, etc.)<br>These items are not treated as deleted<br>Unlock or allow access, then sync again |
| Sync output shows "Bitwarden 한도를 넘어 올리지 않았습니다" (not uploaded because it exceeds Bitwarden's limit) | The username exceeds the Bitwarden field limit or the password exceeds 60,000 bytes (4.10)<br>The item exists only in the OS store and the sync folder and does not reach the phone or other internet-connected PCs<br>Once the value is reduced to within the limit, it is sent at the next sync |
| Sync output shows "오래된 파일을 건너뛰었습니다" (skipped an outdated file) | A file written before the one already merged was copied<br>Copy the latest file from that device again |
| Sync fails with "폴더 키(keyring/KS_FOLDER_KEY)가 없어 폴더와 동기화하지 못했습니다" (could not sync with the folder because the folder key is missing) | The folder key in the OS store was deleted<br>Reconnect by entering the sync password on the Folder tab of the setup window |
| Notice "같은 이름이 여럿이라 동기화하지 않은 항목" (items not synced because of duplicate names) | The user keeps only one item with that name in the `keyring` folder of the Bitwarden app |
| The list shows "주소가 다른 후보" (candidates with a different address) | No item matches the target address<br>The agent asks whether to use a candidate item for that address<br>The user saves a matching item, or fixes the candidate item's website |
| A Linux command exits with code 6 and shows "키링이 잠겨 있습니다" (the keyring is locked) | The keyring is locked by the PIN lock<br>Enter the PIN with `keyring.js unlock`, then run the command again<br>For a cron job, connect over SSH or similar and unlock |
| A macOS command exits with code 6 and shows "Touch ID 로 잠금 해제를 승인한 뒤" (approve the unlock with Touch ID) | The keyring is locked by the Touch ID lock and the unlock was not granted<br>Approve the Touch ID window and run the same command again<br>An SSH session cannot show the Touch ID window; unlock with `scripts/lock.sh unlock` in a local terminal on the Mac, then run the same command again<br>This works only while the Mac's screen stays unlocked ("Protection and limits" in the macOS section) |
| The Lock tab or a command's output (exit code 1) shows "이 Mac 에서 잠금 키를 쓸 수 없습니다" (the lock key cannot be used on this Mac) | Lock settings moved from another Mac<br>Run [Reset keyring], then connect sync again (section 2 "macOS Touch ID lock") |
| The unlock screen shows "PIN 을 여러 번 틀려 N초 뒤에 다시 시도할 수 있습니다" (wrong PIN too many times, try again in N seconds) | The PIN was wrong 10 times in a row<br>Enter it again after the shown time |
| Forgot the Linux PIN | If phone approval is registered, a new PIN can be set without resetting<br>Otherwise reset with [Forgot PIN] on the Lock tab of the setup window, then reconnect Bitwarden or the sync folder<br>Items never synced cannot be recovered ("Lost PIN" under "Linux" in section 2) |
| The Linux keyring locked earlier than expected | Check the reason on the "마지막 잠김:" (last locked) line of `keyring.js status`<br>If it says "상주 프로그램이 강제 종료됨" (the resident process was killed), run `termux-wake-lock` on Termux and exclude Termux from battery optimization |
| A keychain permission dialog appears on macOS | The user chooses "Always Allow" |
| On Linux, a "직접 실행:" (run directly:) command appears instead of the input window | No terminal was found to show the input window<br>The user runs the displayed command in their own terminal, then tells the agent it is done<br>If the agent runs inside tmux, the input window appears automatically |
| The keyring input window appears even though the browser password manager has the value | The site address in the password manager differs from the visited address, or autofill failed<br>Check the address saved in the password manager |
| The list shows "만료 지남" (expired) or "만료 임박" (expiring soon) | Issue a new value and save it under the same title, or delete the item if it is no longer used |
| The save window or setup window appears in an unwanted language | The window language follows the system language (3)<br>Set the environment variable `AGENT_KEYRING_LANG` to `ko` or `en` and restart the agent |
| Upgraded from 2.1.x or earlier | Ask the agent "Clean up the keyring shell load lines" (removes old load lines left in shell configuration) and "Migrate old items" (moves items with the old prefix) |

## 10. Changelog

Detailed changes for each version and the actions needed when upgrading are recorded in [CHANGELOG.md](skills/agent-keyring/CHANGELOG.md) (in Korean).

| Version | Main changes |
|---|---|
| 3.10.0 | Copy to clipboard (macOS, Windows, Linux and Termux): "Copy the GITHUB password" puts the value on the clipboard without showing it in the conversation and clears it after 30 seconds |
| 3.9.1 | Fixed enabling the lock stopping with "value too long" because of the long Bitwarden access token (macOS, long internal items are stored in parts), `Sync folders` [Choose...] on the setup window's Bitwarden tab, folder selection window now says "default" |
| 3.9.0 | "Use lock" toggle on the setup Lock tab (turning it on fills 15 minutes and 4 hours; turning it off and saving turns the lock off), macOS temporary lock (use block): "키링 잠가줘" (lock the keyring) blocks keyring commands when the lock is not in use and Touch ID releases it, lock-exempt items (for batch jobs, macOS and Linux): items usable without approval while locked, picked per device, conversation examples and remote unlock steps |
| 3.8.0 | Change lock times with phone approval (macOS): `lock.sh settings --phone`, the approval page shows the new values, a fingerprint approval per change<br>The phone link output now says to pass the link first and run phone wait in the background |
| 3.7.1 | Phone approval unlock guidance fix: the AI does not wait on `phone wait` in the response that passes the approval link (runs it in the background and ends the response)<br>Fixes the link not reaching remote or phone users |
| 3.7.0 | macOS menu bar lock warning: the icon blinks from 1 minute before locking (an orange icon with "Reduce motion"), menu "계속 쓰기" (Keep Using) postpones a lock from the time-after-last-use rule, remaining time under 1 minute in seconds, hovering over the icon shows the remaining time in seconds |
| 3.6.0 | Phone approval (optional, macOS and Linux): unlock with a phone fingerprint, registration after [저장] (Save) in the Lock tab, `phone add`, `phone remove`, on Linux a new PIN through phone approval when the PIN is lost, a resident program started from SSH exits when it locks, executable name `keyring`, guidance for cleaning up leftovers of old versions |
| 3.5.0 | macOS lock improvements<br>The resident program and the menu bar icon stay after locking (key-ring icon, "잠금 해제…" (Unlock…), "키링 끝내기" (Quit Keyring)), lifetime rules (with and without a maximum time), the resident program became the app bundle "키링" (`scripts/mac/AgentKeyring.app`), `ksagent quit`, a locked resident program unlocks itself with Touch ID, an empty maximum means no maximum time<br>Automatic reclaim of a stale `sync.lock` whose holder process no longer exists (macOS, Linux) |
| 3.4.0 | Added the macOS Touch ID lock (optional, off by default)<br>Passwords are encrypted (`ks1:`) with a master key wrapped by a Secure Enclave key and unlocked with Touch ID<br>Lock tab in the setup window (time rules: after last use, maximum), `scripts/lock.sh status`, `lock`, `unlock`, immediate lock on sleep, screen lock and user switch, menu bar, exit code 6 while locked, one pull after unlocking, [Reset lock]<br>Not available on Macs without Secure Enclave |
| 3.3.0 | Added the Linux PIN lock (optional, off by default)<br>Lock tab in the setup window, `keyring.js unlock`, `lock`, `status`, exit code 6 while locked (sync included), PIN screen and rerun for commands run directly in a terminal, one pull after unlocking, [Forgot PIN] reset on the Lock tab, last lock reason in `status`<br>On Termux, Android Keystore is used when Termux:API is installed<br>Skill docs (SKILL.md, references) rewritten in English with the Korean sources (`*.ko.md`) kept alongside; the agent replies in the language asked for in the conversation or the language of the OS locale |
| 3.2.0 | Save window and setup window shown in English depending on the system language (can be set with `AGENT_KEYRING_LANG`)<br>Added the English manual (README.en.md) and updated the manual's screenshots |
| 3.1.0 | Added the sync folder (for internal-network PCs without internet access; the user carries per-device encrypted files)<br>Setup window changed to Bitwarden and Folder tabs<br>Conflict resolution now based on original modification time<br>Long passwords exceeding Bitwarden's field limit are split when stored<br>Notes field in the save window made five lines tall |
| 3.0.7 | Removed the guidance text from the Linux setup window and added a link line that opens the API key page<br>Removed the descriptive text for the save and setup windows from the manual, keeping only the screenshots |
| 3.0.6 | Removed the guidance text from the Linux save window<br>Added a how-it-works diagram and screenshots of the save and setup windows to the manual |
| 3.0.5 | Changed examples in the manual and SKILL.md to generic items (GitHub, a generic API, a dev DB)<br>Behavior unchanged |
| 3.0.4 | Fixed an issue where editing and saving an existing item did not change the Bitwarden value and the next sync reverted the OS store to the old value (`data` field excluded from edit requests, value verified after upload, unapplied edits uploaded again)<br>Added an eye button to the password field of the macOS save window, unified the save window title as "키링에 저장" (Save to Keyring), removed the title-rule guidance text |
| 3.0.3 | Browser logins use autofill from the Bitwarden extension installed in the browser first (install it separately in the automation browser's profile)<br>Added usage for script runners that do not inherit environment variables<br>Removed the guidance on keeping focus with MCP browser and screen-control tools while another program types keys<br>Turned on the "don't ask again on this browser" option on the two-step login screen |
| 3.0.2 | Fixed Bitwarden setup and sync on Windows failing with "Cannot send a content-body with this verb-type" (an empty body was attached to GET requests)<br>Added a "보기" (Show) checkbox to the password fields of the Windows setup and save windows |
| 3.0.1 | Renamed the setup window's confirm button from "잠금 해제" (Unlock) to "저장" (Save)<br>Laid out the macOS setup window's buttons in one row (disconnect on the left, cancel and save on the right), removed the guidance text at the top, and show the reason for a connection failure in red at the top of the window |
| 3.0.0 | Replaced sync with two-way Bitwarden sync (OS store remains the working store; connecting Bitwarden is optional)<br>Removed age, git and folder sync, PC approval and GitHub login<br>Added Bitwarden v2 encryption, Argon2id, read-only sync of other folders and disconnecting<br>Reworked list lookup with address proximity and BM25 ranking (`--query`; items with a different host are separate candidates) |
| 2.4.0 | Unified sync output to the formal polite style (합니다체) and used device names instead of "this PC"<br>Organized pending approvals and approval requests as notices and questions at the end of the output (numbered choice when there are several requests); public keys show only the first 16 characters |
| 2.3.3 | New-version notice asks "Update now?"; if the user agrees, the Claude Code plugin is updated with the `claude plugin` command<br>Quantum-resistant sync keys generated on all OSes (`age-keygen -pq`); old-format (X25519) sync files discarded and recreated |
| 2.3.2 | Single-pass list lookup (`--any`, `-Any`); no waiting for automatic receive when the item is found; on Windows, lookup and the save window run in one process (`-Save`) |
| 2.3.1 | Automatic cleanup of previous version folders in the Claude Code plugin cache |
| 2.3.0 | Linux support (terminal input window, Secret Service or encrypted file store)<br>Importing from plaintext files and update notices available on Linux<br>Automatic receive on list queries and when an item is not found |
| 2.2.1 | List filtering (website, service name)<br>Sync result log and notices for failures and pending approvals<br>Automatic key generation on sync; sync right after saving setup<br>Waits for automatic sync to complete and shows the result; a PC waiting for approval checks approval immediately |
| 2.2.0 | Limited value delivery to a single command and the selected fields (dropped bulk registration at shell startup)<br>Reorganized around login automation (terminal, browser, apps)<br>Default authentication methods first, saving from an input window during a task, token recognition, importing from plaintext files, expiry notices<br>Installation support for Codex, Gemini CLI and Antigravity<br>New-PC approval<br>GitHub login and token-input authentication<br>Quantum-resistant age keys<br>Automatic installation of age and gh |
| 2.1.x | Safe sync merging (cloud not yet updated, concurrent writes, conflict copies)<br>Support for all characters in passwords and split storage of long values |
| 2.0.0 | Renamed from keychain-secrets to agent-keyring<br>Introduced the `keyring/` item prefix |
| 1.x | First version<br>Storage in macOS Keychain and Windows Credential Manager, input window, setup window, sync between PCs, updates |
