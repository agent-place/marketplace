# agent-keyring on Linux

[한국어](linux.md) | **English**

[Back to README](../README.en.md)

## Requirements

Install as described under [Installation in the README](../README.en.md#installation). The following tools are also required.

| Tool | Purpose | Install example |
|---|---|---|
| node 18 or later | Runs the keyring commands | Debian-based: `apt install nodejs` |
| secret-tool (optional) | Stores items in Secret Service | `apt install libsecret-tools`<br>Without it, the encrypted file store is used |

## Where input windows appear

Input windows are shown as terminal screens (TUI). The keyring looks for a place to show them in this order: the terminal running the agent, tmux, a desktop terminal app.

If none is available, the agent tells the user a command to run in their own terminal.

- If the agent runs inside tmux, input windows appear in the same tmux window
- Bitwarden sync and folder sync need no additional tools
- Other features, such as importing from plaintext files and update notices, work the same as on macOS

## Clipboard tools

To use [copy to clipboard](usage.en.md#copy-to-clipboard), the user must install a clipboard tool.

- Termux: `pkg install termux-api` and the Termux:API app
- Wayland desktops: `wl-clipboard`
- X11 desktops: `xclip` or `xsel`

## PIN lock

On Linux (including Termux), stored passwords can be locked with a numeric PIN.

The lock is off by default. If it is not set up, every command works as before.

With the lock on, each item's password is encrypted with a per-device master key and stored.

The master key is held in the memory of the resident program only after the PIN is entered. When the configured time has passed, the resident program ends and the keyring is locked again.

Usernames, websites and notes are not encrypted, so the list can still be read while locked.

### Setup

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
- Lock exempt: the user picks items to use without a PIN even while locked with [Choose...] (Enter) on the "Lock exempt" row (see [Lock-exempt items (for batch jobs)](macos.en.md#lock-exempt-items-for-batch-jobs))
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

### PIN rules

- The PIN contains digits only
- 4 or more digits when Android Keystore is available (Termux with Termux:API), otherwise 8 or more
- After 10 wrong entries in a row, a 60-second wait before trying again
  - Each further wrong entry doubles the wait, up to 1 hour
- A wrong Current PIN on the Lock tab of the setup window counts toward the same total
- Forgotten PIN: see "Lost PIN" below
  - Items synced through Bitwarden or a sync folder remain in Bitwarden and on other devices

### Usage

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

### Termux

- To use Android Keystore together with the PIN, install the Termux:API app (F-Droid) and run `pkg install termux-api` in Termux
  - Without them, the Lock tab shows an install recommendation and the PIN must have 8 or more digits
- Android may end background processes, for example through battery optimization; when the resident program ends, the keyring is locked
  - On a device that runs automated jobs: running `termux-wake-lock` and excluding Termux from battery optimization recommended
  - The Lock tab on Termux shows this advice as well
- When the resident program ends without recording a reason (Android cleaning up background processes, a device restart, etc.), `status` shows "마지막 잠김: 상주 프로그램이 강제 종료됨" (last locked: the resident process was killed)
- A lock set up with Android Keystore can also be unlocked from a shell reached over SSH
  - Unlocking waits up to 10 seconds for Keystore to respond
- Behavior on Termux (Keystore detection, background termination, cron jobs) not checked on a real device

### Protection and limits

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
  - For macOS, see [Touch ID lock](macos.en.md#touch-id-lock)

### Lost PIN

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
