# Windows lock (Windows Hello, keyring PIN)

Follow this document for requests about the keyring lock on Windows. `$D` is `scripts/` in the skill folder and `$PS` is the PowerShell call form at the top of SKILL.md.
macOS uses `references/macos-lock.md`, Linux uses "PIN lock" in `references/linux.md`.

An optional feature that locks saved passwords. It is off by default; when it is off, no resident program starts and everything works as before.
When it is on, item passwords are encrypted (`ks1:`, AES-256-GCM) with a master key made on this PC and kept in Credential Manager. The master key is wrapped with a Windows Hello signature or a keyring PIN; after approval the resident program holds it in memory only.
Username, website and notes are not encrypted. The list and `get NAME user|site|memo` work while locked.

The resident program is `$D/windows/agent.ps1`, run by Windows PowerShell 5.1 with no separate executable; Task Manager shows it as `Windows PowerShell`.
It starts at the first approval and ends at sign-out or restart. It shows a padlock icon in the notification area (unlock, lock now, settings, quit). After locking, the icon stays and only the master key is erased.

Automated tests covered only the keyring PIN method on PowerShell 7. The Windows Hello window, the notification area icon, the PIN window and screen-lock detection have not been checked on a real Windows PC.
Phone approval (below) was tested automatically with an isolated config folder and a phone simulator (the same crypto code as the approval page). Registering and approving with a real phone has not been checked by a person yet.

## Turning on, changing settings, turning off
- For "키링 잠금 켜줘" (turn on keyring lock), open the setup window on the Lock tab (timeout 300000)
  ```bash
  KS_SETUP_TAB=lock $PS $D/windows/kc.ps1 setup
  ```
  In the PowerShell tool, set `$env:KS_SETUP_TAB = 'lock'` first and remove it afterwards
- The user turns the lock on or off, resets it and picks lock-exempt items in the setup window. The AI does not do it, and never takes the PIN in the conversation

  | Field | Rule |
  |---|---|
  | 잠금 사용 (Use lock) | Applied only after [저장] (Save). When turned on with all time fields empty, the recommended values (15 minutes / 4 hours) are filled in |
  | 마지막 사용 후 (After last use) | Locks when this time passes after the last request. Automatic sync and pull do not count as requests. Empty: no idle lock |
  | 최대 유지 (Unlocked at most) | Locks when this time passes after unlocking. Empty: 30 days |
  | 승인 방식 (Approve with) | `Windows Hello` (fingerprint, face, Hello PIN) or `키링 PIN` (keyring PIN, 8 or more digits). Choose the keyring PIN if Hello is not set up or nobody sits at the PC |
  | 잠금 제외 (Lock exempt) | Selected items are not encrypted and are used without approval even while locked. For batch jobs. Applies to this PC only |

  - Fill in at least one time field when turning the lock on; each group is 30 days or less in total
- On a PC without Windows Hello set up, the `Windows Hello` option is not hidden; it shows as `Windows Hello (설정 필요)` (setup needed). Choosing it and pressing [저장] (Save) opens the sign-in options of Windows Settings (`ms-settings:signinoptions`) and shows `Windows Hello 가 설정돼 있지 않습니다. … 다시 [저장]하십시오` (Windows Hello is not set up ... save again). The lock is not turned on
  - After the user creates a Hello PIN (or fingerprint, face) and comes back, pressing [저장] again continues. To go without Hello, choose the keyring PIN
- The bottom of the Lock tab has a phone approval status line: `폰 승인: 등록됨 (패스키 XXXXXXXX)` (registered) or `폰 승인: 등록 안 됨 · 저장하면 등록 화면이 이어집니다` (not registered; saving continues to registration). If the lock is on and nothing is registered, [저장] is followed by the `키링 폰 승인 등록` (register keyring phone approval) window (see "Phone approval" below). [나중에] (Later) skips registration
- When turning on with Windows Hello, a key is created and values are encrypted only after the same signature came out twice. The Hello window appears three times. If the check fails, nothing is changed
- Changing settings and turning the lock off need approval again even while unlocked
- Turning it off stores every value unencrypted again. If any value cannot be opened, nothing is changed and the item names are reported

## When it locks
- The time after last use or the maximum time passes, the screen is locked or the user is switched, sleep, `kc.ps1 lock`, [지금 잠그기] (Lock now) or [키링 끝내기] (Quit Keyring) on the icon
- After unlocking, a hidden process encrypts items left in plaintext and pulls sync once

## Commands
| Command | Behavior |
|---|---|
| `$PS $D/windows/kc.ps1 lock` | Locks now: `잠갔습니다` (locked) or `이미 잠겨 있습니다` (already locked). If the lock is not in use, sets the temporary lock |
| `$PS $D/windows/kc.ps1 unlock` | Shows the approval window and releases the lock or the temporary lock (timeout 300000). 6 if not approved |
| `$PS $D/windows/kc.ps1 lock-status` | Status lines (no secret values). While locked, also why it last locked. Phone approval line `폰 승인: 등록됨 (패스키 XXXXXXXX[, 임시 잠금용], kc.ps1 unlock -Phone)` (registered[, for the temporary lock]) or `폰 승인: 등록 안 됨 (kc.ps1 phone add)` (not registered), and a line for a request waiting for a response |
| `$PS $D/windows/kc.ps1 unlock -Phone` | Prints a phone approval link and exits at once (see "Phone approval" below). Unlocks the lock if in use, otherwise releases the temporary lock. If already unlocked (not on hold), 0 without a link. Phone approval not registered: 1 |
| `$PS $D/windows/kc.ps1 phone add [-Replace] [-Page URL]` | Registers phone approval (at this PC). After approval (lock: Windows Hello or keyring PIN; temporary lock: Windows Hello or a confirmation window), opens the `키링 폰 승인 등록` window (QR, link) and waits for the result (timeout 600000). Registered 0, [나중에] (Later), denied or timed out 6, already registered 3 (register again with `-Replace`), where no window can be shown such as SSH 1, malformed page URL 2 |
| `$PS $D/windows/kc.ps1 phone remove` | Removes the phone approval registration. It does not lower security, so no authentication. Also cancels a waiting phone request |
| `$PS $D/windows/kc.ps1 phone wait [seconds]` | Waits for the result of the last phone request (registration, approval). Success 0, denied or timed out 6, no waiting request 1 |

- `kc.ps1 bw-unlock` is for the Bitwarden master password (`unlock` up to 3.10.0)

## Exit code 6
- Commands that need values (`with-keyring.ps1`, `export-env.ps1`, `Invoke-WithKeyring`, `copy`, `save.ps1`, `edit`, `rename`, `put`, `import.ps1 apply`, `sync.ps1`) show the approval window while locked. If it is cancelled or gets no answer for 60 seconds, they end with 6 and a reason such as `키링이 잠겨 있습니다. kc.ps1 unlock 으로 승인한 뒤 다시 시도하십시오.` (the keyring is locked; approve with kc.ps1 unlock, then try again)
  - With phone approval registered, the next line is `폰 승인으로 열려면: kc.ps1 unlock -Phone` (to unlock with phone approval). For a user away from the PC, follow the unlock steps in "Phone approval" below
- Tell the user in one line, ask for approval, and run the same command once more. If it is 6 again, stop and report
- Automatic sync and pull are skipped without a window (`잠겨 있어 동기화를 건너뜀`, skipped sync because locked) and leave no failure notice
- Commands that came in over SSH end with 6 immediately, without a window
  - With the keyring PIN, the user runs `kc.ps1 unlock` in the SSH terminal and types the PIN there
  - With Windows Hello, no window can be shown over SSH. With phone approval registered, `kc.ps1 unlock` over SSH prints a phone approval link instead of the window (the temporary lock too). Without a registration, unlock at the PC

## Temporary lock
- For "키링 잠가줘" (lock the keyring) while the lock is not in use, `kc.ps1 lock` puts `hold.json` in the config folder. Tell the user that values are not encrypted and only keyring commands are blocked
- A command that needs values shows an approval window and continues after approval. 6 if not approved. The approval method is chosen in this order
  1. The Windows Hello window (when Hello is available)
  2. Phone approval (when Hello is unavailable and phone approval is registered). The `키링 폰 승인` (keyring phone approval) window shows a QR code and link; approving with the fingerprint on the phone releases it
  3. A confirmation window (a [풀기] (Release) button, when neither Hello nor a phone registration exists)
- Weakness of the confirmation window: it only checks that someone is there, not who. Anyone at the PC, or a program with the same user's privileges that drives the screen, can press [풀기]. When leaving the PC, also use the Windows screen lock (Win+L), set up Windows Hello, or register phone approval
  - Requiring the keyring PIN instead of the confirmation window can be added later; the approval methods are kept as a list (`Get-KsHoldMethods` in `agent.ps1`)
- `kc.ps1 unlock -Phone` also releases it (phone approval registration needed). Over SSH only phone approval can release it
- The AI never deletes `hold.json`. Turning the lock on removes it
- Turning the lock on removes a phone approval registration made for the temporary lock (register again for the lock; the result line includes `임시 잠금용 폰 승인 등록을 지웠습니다(잠금용으로 다시 등록)`)

## Phone approval
An optional feature for unlocking the lock (or releasing the temporary lock) with a phone fingerprint when away from the PC. The approval page, relay and link format are the same as on macOS and Linux ("Phone approval" in `references/macos-lock.md`).

- Parts
  - Approval page: `https://agent-place.github.io/marketplace/keyring/`. It authenticates the phone passkey (WebAuthn `prf` extension) with the fingerprint and produces the PRF value
  - PC key share: the internal Credential Manager item `keyring/KS_PHONE_KEY` (random 32 bytes, not sealed, not synced)
  - Registration: `keyring/KS_PHONE` (passkey ID, next salt, wrapped copy; no secret values), noting whether it is for the lock or the temporary lock
  - Relay: `ppng.io`. Only ciphertext passes, through a random path made for each request
- With the lock in use, the master key is wrapped once more with the PC key share and the phone PRF value. Neither alone opens it. The master key is opened only inside the resident program and checked against the settings verifier
- The temporary lock (lock not in use) has no master key. A random value is wrapped the same way, and whether the phone response opens it confirms that the registered passkey approved this request made by this PC
- Each request has a new one-time key and expiry (5 minutes) and the response is encrypted to that key. Every approval rotates the salt and rewraps, so replaying an old response or bringing the response to another request does not open it
- The approval page shows the requesting device as `<computer name> · Windows <version> · <key fingerprint, 6 chars>` (e.g. `DESKTOP-AB12 · Windows 11 24H2 · 3f9a0c`). Do not approve a device name you did not request
- Phone PRF values and keys are never left in output, logs or files in plaintext. `phone.json` in the config folder holds only the request ID, state and link

Registration (once, at this PC)
- When first turning the lock on: [저장] (Save) on the Lock tab is followed by the `키링 폰 승인 등록` window
- Later: for "폰 승인 등록해줘" (register phone approval) the AI runs `kc.ps1 phone add` (timeout 600000). With the lock in use, after Windows Hello or the keyring PIN; otherwise after Windows Hello (or a confirmation window if unavailable), the window opens and the command ends with a result line when it closes
  - If already registered: 3 and `다시 등록하려면: kc.ps1 phone add -Replace` (to register again). Run again with `-Replace` only when the user wants it. If the new registration is not finished, the old one stays
  - Where no window can be shown, such as SSH: 1
- The window: scan the QR code with the phone camera, or send the link to the phone with [링크 복사] (Copy link). The remaining time is shown. After picking or creating the passkey on the phone and approving with the fingerprint, `폰 승인을 등록했습니다 (패스키 XXXXXXXX)` (registered) appears (`, 임시 잠금용` (for the temporary lock) is added for the temporary lock). [나중에] (Later) cancels the request

Unlock (from outside)
1. When the user asks "폰으로 잠금 해제" (unlock with the phone), the AI runs `kc.ps1 unlock -Phone`
2. The AI passes the printed link in the conversation. If the tool supports background runs, start `kc.ps1 phone wait` in the background. Then end the response
3. The user opens the link on the phone and approves with the fingerprint
4. When the background wait reports completion, or the user says they approved, the AI runs `kc.ps1 phone wait` (timeout 330000 or more). 0 means opened (`폰 승인으로 키링 잠금을 해제했습니다` (unlocked) or `폰 승인으로 임시 잠금을 풀었습니다` (temporary lock released)), 6 means denied or timed out

- The link is printed and the command ends for the same reason as on macOS. A detached waiter (`agent.ps1 -PhoneServe`) receives the response. A new request ends the old waiter
- The AI runs `unlock -Phone` only when the user asks. If the user receives an approval link they did not ask for, tell them not to open it
- Changing lock times by phone (macOS `settings --phone`) is not supported on Windows. Change them on the Lock tab of the setup window

Removing the registration
- "폰 승인 지워줘" (remove phone approval; phone lost or replaced): `kc.ps1 phone remove`. Result `폰 승인 등록을 지웠습니다` (removed)
- Turning the lock off and [키링 초기화] (Reset Keyring) also remove it. Turning the lock on removes a temporary lock registration (register again for the lock)

Protection
- The PC key share is a Credential Manager item read without approval. Malware with the same user's privileges working together with the operator of the approval page could open it without the phone fingerprint. Salt rotation limits that to the time since the last phone approval. If that is not acceptable, do not register, or remove it with `kc.ps1 phone remove`
## Resetting the keyring
- When the PIN is forgotten or Windows Hello was set up again so the lock cannot be opened, the user uses [키링 초기화] (Reset Keyring) on the Lock tab. The AI does not do it
- It deletes every encrypted item, disconnects Bitwarden and the folder, then turns the lock off. Items that were never synced cannot be recovered
- Items removed by the reset are not spread to other devices as deletions. After reconnecting, they come back from Bitwarden and the sync folder (including this PC's old file)
- Ten wrong keyring PINs in a row start a wait of 60 seconds, doubling up to one hour

## Protection and limits
- While locked, copying or reading the values in Credential Manager yields only ciphertext
- While unlocked, programs with the same user's privileges can get values through keyring commands. Only the same user can open the pipe
- Programs with the same user's privileges can read the resident program's memory or change the skill files. This is not prevented
- If `keyring/KS_LOCK` is deleted, encrypted values cannot be opened
- If the first unlock is done in an elevated terminal, non-elevated commands cannot reach the resident program. Use [키링 끝내기] (Quit Keyring) on the icon, then unlock again without elevation
- A `sync.lock` left by a killed sync is taken again by the next sync (it is held by keeping the file open)
