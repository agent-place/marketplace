# Setup (Bitwarden, sync folder)
<!-- Translated from setup.ko.md (source). Edit the Korean file first, then update this file. -->

`$D` is `scripts/` in the skill folder, and `$PS` is `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` (start of SKILL.md). Never print or record secret values.

Sync is optional. If not connected, the keyring uses only the OS store and does not sync. There are two targets; connect one or both.
- Bitwarden: reconciles the OS store and the `keyring` folder of the Bitwarden vault in both directions. Carries items between internet PCs and phones. Works with free accounts, paid accounts and self-hosting (Vaultwarden, etc.)
- Sync folder: each device writes an encrypted file (`<device name>.keyring`) to the folder and reads the other devices' files in the folder to reconcile. For internal-network PCs without internet access. The user carries the files (USB, network transfer system, sync program)
- An internet PC with both connected links the two targets. Rules are in `references/sync.md`

## Setup window
Open the setup window on requests such as "셋업해줘" (set up), "Bitwarden 연결해줘" (connect Bitwarden), "폴더 동기화 연결해줘" (connect folder sync), "내부망 PC 연결" (connect internal-network PC) or "동기화 설정" (sync settings). Never take the values the window asks for in the conversation. Give a generous timeout (300000).
```bash
osascript -l JavaScript $D/bw.js setup           # macOS
$PS $D/windows/kc.ps1 setup                      # Windows
node $D/linux/keyring.js setup                   # Linux (terminal-screen input window, references/linux.md)
```
- The gear button at the top right of the save input window also opens the setup window
- The window title is `키링 동기화` (Keyring Sync), and it has a Bitwarden tab and a Folder tab. On a PC with only the folder connected it opens on the Folder tab, otherwise on the Bitwarden tab
  - If folder sync was requested but the window opens on the Bitwarden tab, tell the user to switch to the Folder tab. On Linux, switch with ←/→ while the cursor is on the tab header row
- `[저장]` (Save) saves and connects only the current tab. `[해지]` (Disconnect) appears only on a connected tab and disconnects only that target ("Status and disconnecting" in `references/sync.md`)
- On a connected tab, the password fields are empty. Saving with them empty changes only the other fields
- Status line under the tabs: last sync time (Bitwarden `12-15 10:46 동기화`, folder `12-15 10:46 동기화 / 기기 2대` (synced at; 2 devices)), or `연결 안 됨` (Not connected) before connecting

### Bitwarden tab
- Server URL: default `https://vault.bitwarden.com`. The EU server is `https://vault.bitwarden.eu`; for self-hosting, its address (`https://` only)
- client_id and client_secret: the personal API key from Settings > Security > Keys > View API key in the Bitwarden web vault. A link to that page is at the top of the window
- Master password: used only to decrypt the user key, and not stored
- Saving unlocks, downloads the vault, and continues to the folder selection window. Then run the sync from `references/sync.md`, as for "동기화해줘" (sync), to finish the first sync
- Tell the user the result line `잠금 해제했습니다: <계정> (keyring 폴더 항목 N개)` (unlocked: <account> (N items in the keyring folder))
- `마스터 암호가 맞지 않습니다` (master password is incorrect) (exit code 5) and `Bitwarden 로그인에 실패했습니다` (Bitwarden login failed) (API key error): report them as they are and open the window again

### Folder tab
- Folder: default `~/agent-keyring` (Windows `%USERPROFILE%\agent-keyring`). Pick it with `[선택...]` (Choose...) (macOS, Windows) or type it. If it does not exist, it is created on save
- Device name: prefilled with the computer name. It becomes this PC's file name (`<device name>.keyring`; characters other than letters, digits, `.`, `_` and `-` become `_`)
- Sync password: 12 characters or more. Not stored (used only to wrap the folder key)
- Confirm password: shown only when the folder has no `.keyring` file (the first PC to connect sets a new sync password). If the path was typed, the field is shown on `[저장]` (Save) and the window stays open
- If the folder has files, the sync password is verified against them. If wrong, the field is marked as an error and the window stays open
- Saving connects and runs the first sync. Report the result lines as they are
  - `폴더 동기화를 연결했습니다: ~/agent-keyring (기기 이름 MacBook-Pro, 새 동기화 암호)` (folder sync connected: ... (device name MacBook-Pro, new sync password)) or `(…, 폴더에 있는 파일의 동기화 암호)` (…, sync password of the files in the folder)
  - The next lines are the first sync result (`references/sync.md`). On failure, `첫 동기화 종료 코드: N` (first sync exit code: N) also appears
- Field error lines: `동기화 암호는 12자 이상이어야 합니다` (sync password must be 12 characters or more), `암호 확인이 동기화 암호와 다릅니다` (confirmation differs from the sync password), `동기화 암호가 맞지 않습니다` (sync password is incorrect), `폴더에 같은 이름의 다른 기기 파일이 있습니다: <파일>. 기기 이름을 바꾸십시오.` (another device's file with the same name is in the folder: <file>. Change the device name.) (names differing only in case count as the same), `폴더를 만들지 못했습니다: <경로> (<이유>)` (could not create folder: <path> (<reason>)), `폴더가 아닙니다: <경로>` (not a folder: <path>)
- On a connected PC, leaving the sync password empty and changing only the folder or device name gives `폴더 동기화 설정을 바꿨습니다: <경로> (기기 이름 <이름>)` (folder sync settings changed: <path> (device name <name>)). Changing the device name writes the file under the new name and then deletes this PC's file under the old name (`예전 이름의 이 PC 파일을 폴더에서 지웠습니다: <파일>` (deleted this PC's file under the old name from the folder: <file>))
- The sync password is needed only when connecting a new PC. Recommend that the user keep it as a Bitwarden item
- To connect another PC after the first one, guide the user to first copy the first PC's file into that PC's folder. Connecting with an empty folder first creates a new sync password, and the two PCs' files skip each other
- The commands `bw.js folder-connect`, `keyring.js folder connect` and `kc.ps1 folder-connect` take the sync password as JSON on standard input. They are for the setup window and tests. The AI never takes the sync password in the conversation to pass it on; it opens the setup window

## Folder selection
Opens after setup, and also from `동기화 폴더` (Sync folders) [선택...] on the Bitwarden tab of the setup window (shown only when connected). For the request "동기화할 폴더 바꿔줘" (change folders to sync), open it with the command below.
```bash
osascript -l JavaScript $D/bw.js folders         # macOS
$PS $D/windows/kc.ps1 folders                    # Windows
node $D/linux/keyring.js bitwarden folders       # Linux
```
- The `keyring` folder is the default and is always synced (read and write). Other selected folders are read-only copies ("Other folders" in `references/sync.md`)
- The selected folders are written to `bitwarden.extraFolders` in the config file. A sync after the change applies it

## Stored values and locations
| Value | Location |
|---|---|
| Personal API key | OS store `keyring/KS_BW_API` (username = client_id, password = client_secret) |
| User key (vault key decrypted with the master password) | OS store `keyring/KS_BW_KEY` |
| Access token (until it expires) | OS store `keyring/KS_BW_TOKEN` |
| Server URL, device ID, selected folders | `bitwarden` part of the config file |
| Vault copy (ciphertext as is), sync baseline (ID, modification time, value hash) | Config folder `bitwarden/vault.json`, `base.json` |
| Folder key (username = key ID, password = key) | OS store `keyring/KS_FOLDER_KEY` |
| Folder path, device name, device ID | `folder` part of the config file (disconnecting deletes only the path) |
| Original modification time log (per item: modification time right after writing, original modification time, read-only flag) | Config folder `orig.json` |
| Wrapped folder key, copy of this PC's file, merge baseline per device file (sequence number, value hash), last read files (modification time, size) | Config folder `folder/lock.json`, `self.keyring`, `base/<device ID>.json`, `last-in` |

- No plaintext values are kept in the config folder files above (folder files and `self.keyring` are encrypted with the folder key)
- The master password is not stored. Changing the master password keeps the same user key, so there is no need to unlock again
  - If the account encryption key is rotated, the next sync stops with `저장된 사용자 키로 금고를 풀지 못했습니다` (could not decrypt the vault with the saved user key) (exit code 4). Unlock again in the setup window
  - If the API key is rotated, it stops with `Bitwarden 로그인에 실패했습니다`. Enter the new API key in the setup window
- Names starting with `KS_` are internal to the skill. They are not listed, set as environment variables or synced, and are not used as user item names
- Config file (no secrets): macOS and Linux `~/.config/agent-keyring/config.json`, Windows `%APPDATA%\agent-keyring\config.json`

## Supported scope
- The official `bw` CLI and Node are not used. macOS talks directly through JXA (CommonCrypto, URLSession), Windows through PowerShell and `ks.cs` compiled on first run, and Linux through node
- Encryption: reads and writes both Bitwarden's old format (AES-256-CBC + HMAC-SHA256) and the v2 format (COSE, XAES-256-GCM)
- KDF: PBKDF2-SHA256, Argon2id. Argon2id unlocking takes a few seconds (about 2.5 seconds on macOS, measured)
- Only the personal vault is handled. Organization items are not synced
- Bitwarden setup and sync need the network. List, save and use work offline through the OS store
- Folder files: the body is encrypted with AES-256-GCM using the folder key (256-bit). The folder key is wrapped with a key derived from the sync password by Argon2id (t=3, m=64 MiB, p=4) and placed in the header of every device file. The header has no item names or values
- Folder sync does not use the network. All three OSes read and write the same file format
