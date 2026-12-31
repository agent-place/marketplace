# Windows lock (Windows Hello, keyring PIN)

Follow this document for requests about the keyring lock on Windows. `$D` is `scripts/` in the skill folder and `$PS` is the PowerShell call form at the top of SKILL.md.
macOS uses `references/macos-lock.md`, Linux uses "PIN lock" in `references/linux.md`.

An optional feature that locks saved passwords. It is off by default; when it is off, no resident program starts and everything works as before.
When it is on, item passwords are encrypted (`ks1:`, AES-256-GCM) with a master key made on this PC and kept in Credential Manager. The master key is wrapped with a Windows Hello signature or a keyring PIN; after approval the resident program holds it in memory only.
Username, website and notes are not encrypted. The list and `get NAME user|site|memo` work while locked.

The resident program is `$D/windows/agent.ps1`, run by Windows PowerShell 5.1 with no separate executable; Task Manager shows it as `Windows PowerShell`.
It starts at the first approval and ends at sign-out or restart. It shows a padlock icon in the notification area (unlock, lock now, settings, quit). After locking, the icon stays and only the master key is erased.

Automated tests covered only the keyring PIN method on PowerShell 7. The Windows Hello window, the notification area icon, the PIN window and screen-lock detection have not been checked on a real Windows PC.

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
| `$PS $D/windows/kc.ps1 lock-status` | Status lines (no secret values). While locked, also why it last locked |

- `kc.ps1 bw-unlock` is for the Bitwarden master password (`unlock` up to 3.10.0)

## Exit code 6
- Commands that need values (`with-keyring.ps1`, `export-env.ps1`, `Invoke-WithKeyring`, `copy`, `save.ps1`, `edit`, `rename`, `put`, `import.ps1 apply`, `sync.ps1`) show the approval window while locked. If it is cancelled or gets no answer for 60 seconds, they end with 6 and a reason such as `키링이 잠겨 있습니다. kc.ps1 unlock 으로 승인한 뒤 다시 시도하십시오.` (the keyring is locked; approve with kc.ps1 unlock, then try again)
- Tell the user in one line, ask for approval, and run the same command once more. If it is 6 again, stop and report
- Automatic sync and pull are skipped without a window (`잠겨 있어 동기화를 건너뜀`, skipped sync because locked) and leave no failure notice
- Commands that came in over SSH end with 6 immediately, without a window
  - With the keyring PIN, the user runs `kc.ps1 unlock` in the SSH terminal and types the PIN there
  - With Windows Hello, it cannot be unlocked over SSH. Phone approval is not supported on Windows

## Temporary lock
- For "키링 잠가줘" (lock the keyring) while the lock is not in use, `kc.ps1 lock` puts `hold.json` in the config folder. Tell the user that values are not encrypted and only keyring commands are blocked
- A command that needs values shows the Windows Hello window (a confirmation window if Hello is unavailable), and continues after approval. 6 if not approved
- The AI never deletes `hold.json`. Turning the lock on removes it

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
