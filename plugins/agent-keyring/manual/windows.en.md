# agent-keyring on Windows

[한국어](windows.md) | **English**

[Back to README](../README.en.md)

On Windows, secret values are stored in Credential Manager. The save window and the setup window have the same layout as on macOS, and no additional tools are needed.

## Lock

An optional feature that keeps saved passwords encrypted and allows their use only after approval. It is off by default.

Ask the agent "키링 잠금 켜줘" (turn on the keyring lock) to open the Lock tab of the setup window. Select [Use lock], set the times and the approval method, then click [Save].

| Field | Rule |
|---|---|
| After last use | Locks when this time passes after the last request<br>Empty: no lock based on idle time |
| Unlocked at most | Locks when this time passes after unlocking<br>Empty: 30 days |
| Approve with | Windows Hello (fingerprint, face, Hello PIN) or a keyring PIN (8 or more digits)<br>Choose the keyring PIN if Hello is not set up or nobody can approve at the PC |
| Lock exempt | Selected items are not encrypted and can be used without approval even while locked<br>For unattended batch jobs |

- When turning on with Windows Hello, the Hello window appears three times for verification
- Locks at once when the screen is locked, the user is switched, or the PC goes to sleep
- Username, website and notes are not encrypted, so items can be listed while locked
- Changing the lock settings or turning the lock off needs approval again
- If Windows Hello is not set up, the approval method shows "Windows Hello (설정 필요)" (setup needed). Choosing it and pressing [Save] opens the sign-in options of Windows Settings; after creating a Hello PIN, pressing [Save] again continues
- If phone approval is not registered, turning the lock on and pressing [Save] is followed by the phone approval registration window (link and QR code)

The Windows Hello window, the notification area icon and screen-lock detection have not been checked on a real Windows PC. Automated tests used the keyring PIN method. Phone approval was tested automatically with a phone simulator; registering and approving with a real phone has not been checked.

### Lock commands

| Request | Direct command | Behavior |
|---|---|---|
| "키링 잠가줘" (lock the keyring) | `kc.ps1 lock` | Locks at once<br>Sets the temporary lock if the lock is not in use |
| "키링 잠금 해제" (unlock the keyring) | `kc.ps1 unlock` | Shows the approval window and releases the lock or the temporary lock |
| "잠금 상태" (lock status) | `kc.ps1 lock-status` | Shows the lock state and settings |
| "폰으로 키링 잠금 해제해줘" (unlock the keyring with the phone) | `kc.ps1 unlock -Phone` | Shows a phone fingerprint approval link and exits at once (lock and temporary lock)<br>Check the result with `kc.ps1 phone wait` |
| "폰 승인 등록해줘" (register phone approval) | `kc.ps1 phone add` | After approval at the PC, shows the phone approval registration window (link and QR code)<br>If already registered, register again with `-Replace` |
| "폰 승인 지워줘" (remove phone approval) | `kc.ps1 phone remove` | Removes the phone approval registration |

The padlock icon in the notification area also offers unlock, lock and settings. The icon appears at the first approval and disappears at sign-out.

Running a command that needs a value while locked shows the approval window. Without approval, the command exits with code 6.

- Commands run over SSH do not show the approval window
  - With the keyring PIN, run `kc.ps1 unlock` in the SSH terminal and enter the PIN
  - With Windows Hello, no approval window can be shown over SSH. With phone approval registered, `kc.ps1 unlock` shows a phone approval link
- The temporary lock does not encrypt values; it only blocks keyring commands
  - If Windows Hello is unavailable, phone approval releases it (if registered); with neither, a confirmation window
  - The confirmation window does not check who pressed it, so anyone at the PC can release it. When leaving the PC, also use the Windows screen lock (Win+L), set up Windows Hello, or register phone approval

### Resetting the keyring

If the keyring PIN is forgotten, or Windows Hello was set up again and the lock can no longer be opened, use [Reset Keyring] on the Lock tab of the setup window.

- Deletes every encrypted item, disconnects Bitwarden and the sync folder, then turns the lock off
- Synced items come back after reconnecting
- Items that were never synced cannot be recovered

### Protection and limits

- While locked, copying the values in Credential Manager yields only encrypted values
- While unlocked, programs with the same user's privileges can get values through keyring commands
- Programs with the same user's privileges reading the resident program's memory is not prevented
- If the `keyring/KS_LOCK` item is deleted from Credential Manager, encrypted values cannot be read

## Unsupported features

- Changing lock times by phone approval (change them on the Lock tab of the setup window)
- Git connections

## Running directly in a terminal

In PowerShell, load `kc.ps1` and use the values inside an `Invoke-WithKeyring` block. Environment variables exist only inside the block and are restored when the block ends.

```powershell
. <skill folder>\scripts\windows\kc.ps1
Invoke-WithKeyring GITHUB:PW { Invoke-RestMethod https://api.github.com/user -Headers @{ Authorization = "Bearer $env:GITHUB_PW" } }
```

Fields are specified as described in [Choosing fields to pass](usage.en.md#choosing-fields-to-pass).

## Copy to clipboard

- Run directly: `kc.ps1 copy NAME[:PW|USER] [-Clear seconds]`
- Copied values are kept out of clipboard history (Win+V) and cloud clipboard

Common behavior is described in [Copy to clipboard](usage.en.md#copy-to-clipboard).

## File locations

| Item | Location |
|---|---|
| Configuration folder | `%APPDATA%\agent-keyring\` |
| Default sync folder | `%USERPROFILE%\agent-keyring` |

## Limitations

- Notes are limited to 256 characters
- Sessions logged on with an SSH key cannot use Credential Manager, so items may be unreadable
  - Sync does not treat unreadable items as deleted
- Folder sync files are written to a temporary file and then swapped in
  - On some USB and network file systems that do not support the swap, the file is overwritten instead, which is not atomic
- Sync time has not been measured
