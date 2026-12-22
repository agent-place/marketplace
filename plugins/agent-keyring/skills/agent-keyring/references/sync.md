# Sync (Bitwarden, sync folder)
<!-- Translated from sync.ko.md (source). Edit the Korean file first, then update this file. -->

`$D` is `scripts/` in the skill folder, and `$PS` is `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` (start of SKILL.md). Never print or record secret values.

Keyring items always live in the OS store (macOS Keychain, Windows Credential Manager, Linux Secret Service or encrypted file).
The sync targets are Bitwarden (internet PCs, phones) and the sync folder (internal-network PCs; per-device encrypted files the user carries). Connect one or both. If neither is connected, only the OS store is used, without sync.
To connect, follow the setup window in `references/setup.md`.

## Running sync
Run on the request "동기화해줘" (sync). Give a generous timeout (180000). The command is the same whichever of Bitwarden or folder is connected.
```bash
$D/sync.sh                          # macOS
$PS $D/windows/sync.ps1             # Windows
node $D/linux/keyring.js sync       # Linux
```
- Order: (1) folder pull (other devices' files -> OS store) (2) Bitwarden sync (3) folder write (OS store -> this PC's file). Steps that are not connected are skipped
  - In one run, internal-network changes reach Bitwarden, and Bitwarden changes reach this PC's file
- The first line is a summary: `동기화했습니다: 올림 N, 받음 N, 키체인에서 지움 N, Bitwarden 휴지통 N, 충돌 N, 실패 N (항목 N개)` (synced: uploaded N, downloaded N, deleted from Keychain N, Bitwarden trash N, conflicts N, failed N (N items))
  - PC with only the folder connected: `동기화했습니다: 받음 N, 키체인에서 지움 N, 충돌 N, 실패 N (항목 N개)`
  - Windows shows "자격 증명 관리자에서 지움" (deleted from Credential Manager), Linux "바탕 저장소에서 지움" (deleted from backing store)
- On a PC with both connected, the line after the Bitwarden summary is `폴더 받기: 받음 N, 지움 N, 충돌 N` (folder pull: downloaded N, deleted N, conflicts N)
- Report the lines below it (conflicts, reverted, re-uploaded, re-downloaded, skipped, failed, excluded items) to the user as they are
- If a folder is connected, a folder line and the device file list (name, write time, this-PC mark) are appended at the end. The user sees which file is from when and picks the files to carry
  ```
  폴더 ~/agent-keyring
    MacBook-Pro.keyring    12-17 01:06 (이 PC)
    dev-server-1.keyring   12-17 01:06
  ```
  (`폴더` is folder; `(이 PC)` marks this PC.)
- Folder lines (report as they are)
  - `폴더에 접근할 수 없습니다: <경로>` (cannot access folder: <path>): USB not connected or path missing. Only the folder steps are skipped and Bitwarden runs as usual (no effect on the exit code)
  - `오래된 파일을 건너뛰었습니다: <기기 이름>` (skipped an outdated file: <device name>): a file older than what was already merged. Guide the user to carry that device's latest file
  - `손상된 파일을 건너뛰었습니다: <파일>` (skipped a damaged file: <file>), `다른 동기화 암호로 만든 파일을 건너뛰었습니다: <기기 이름>` (skipped a file made with a different sync password: <device name>): only that file is skipped and the rest are merged. The device name is an undecrypted header value, so it is shown up to 64 characters with line breaks and control characters removed
  - `실패: 폴더 키(keyring/KS_FOLDER_KEY)가 없어 폴더와 동기화하지 못했습니다. …` (failed: no folder key, could not sync with the folder): guide the user to reconnect on the Folder tab of the setup window
  - `실패: 폴더에서 받지 못했습니다 (<이유>)` (failed: could not pull from the folder (<reason>)), `실패: 폴더에 쓰지 못했습니다 (<이유>)` (failed: could not write to the folder (<reason>)): only that step stops, and the other steps (Bitwarden, etc.) run. `실패: NAME 키체인에 쓰지 못했습니다` (failed: could not write NAME to Keychain), `실패: NAME 키체인에서 지우지 못했습니다` (failed: could not delete NAME from Keychain) (the store name differs by OS)
- Long passwords (over about 3,690 bytes of plaintext, the password field limit) are uploaded in pieces: the first 3,000 bytes in the password field, the rest in hidden custom fields `keyring-pw-2` ..., the SHA-256 of the whole value in `keyring-pw-sha`, and a note `[agent-keyring] 암호가 길어 나눠 저장함: …` (password is long, stored in pieces) at the end of the Bitwarden notes.
  On pull, the pieces are joined and the note removed. If only the password field is edited in the phone or web vault (check value mismatch), that password field value is taken as the new password. Other custom fields the user added are left alone
- `Bitwarden 한도를 넘어 올리지 않았습니다: NAME (...)` (not uploaded, exceeds Bitwarden limit): an item whose username exceeds about 690 bytes (1000 characters after encryption) or whose password exceeds 60,000 bytes. It is not sent to the server and not counted as a failure (no effect on the exit code).
  It stays in the OS store and sync folder, and appears on every sync until shortened. Tell the user it does not reach phones or other internet PCs
- Store lines (report as they are; the store name differs by OS)
  - `실패: 키체인에서 값을 읽지 못해 동기화하지 않은 항목: NAME, …` (failed: items not synced because their values could not be read from Keychain): items that are listed but whose values could not be read (locked store, access denied). They are not treated as deleted, and no pull, upload or deletion happens for them. This PC's file keeps the previous content. Guide the user to unlock the store and sync again
  - `실패: 키체인 항목 목록을 읽지 못해 동기화하지 않았습니다 (<이유>)` (failed: could not read the Keychain item list, not synced (<reason>)): all three steps of that run are skipped (so an empty list is not taken as everything deleted). On Windows, Credential Manager list errors other than "no items" (error 1168) come out as this line (SSH key logon sessions, etc.)
- Exit codes: 0 success, 1 failure (including partial item failures), 2 offline, 4 unlock required (enter the master password in setup), 5 wrong master password, 6 keyring locked (Linux PIN lock; see the exit code 6 rule in the "Use" section of SKILL.md and "PIN lock" in `references/linux.md`)
- Each result is written to `last-sync.log` in the config folder (last line `== 결과: 종료 코드 N · <UTC 시각> ==` (result: exit code N · <UTC time>)). The list reads this record to show notices
- Even offline, save, rename, delete and use work in the OS store as usual. They are applied to Bitwarden and this PC's file on the next sync

## Reconciliation rules
The target is the items in the `keyring` folder of the Bitwarden vault (other folders selected in setup: "Other folders" below). Item names are `keyring/NAME`.
`bitwarden/base.json` in the config folder holds the last reconciled state (Bitwarden item ID, modification time, value hash), compared against both sides. No plaintext values are kept.

| OS store | Bitwarden | Action |
|---|---|---|
| Changed | Unchanged | Upload to Bitwarden |
| Unchanged | Changed | Write to the OS store |
| Changed | Changed | If the values are equal, nothing. If different, keep the side with the more recent original modification time (`충돌:` (conflict) line). The losing Bitwarden value stays in Bitwarden's password history |
| New item | None | Create in Bitwarden |
| None | New item | Create in the OS store |
| Deleted | Unchanged | Move to the Bitwarden trash (restorable in the Bitwarden app within 30 days) |
| Unchanged | Deleted | Delete from the OS store |
| Deleted | Changed | Recreate from the Bitwarden value |
| Changed | Deleted | Upload to Bitwarden again |

- Original modification time: the time the value was actually edited. When sync writes to the OS store, the store's modification time changes, so (modification time right after writing, original modification time) is recorded in `orig.json` in the config folder, and values unchanged since then are compared by original modification time. For Bitwarden values, `revisionDate` is used
- After uploading, the Bitwarden value is downloaded again and checked. If it differs, a `실패: NAME Bitwarden 에 올렸지만 값이 반영되지 않았습니다` (failed: uploaded NAME to Bitwarden but the value was not applied) line is printed (exit code 1) and the OS store value is left as is. The next sync uploads it again
- If the modification time equals the baseline but the Bitwarden value differs from the baseline (an edit uploaded by 3.0.3 or earlier that was not applied), the OS store value is uploaded again with a `Bitwarden 에 반영되지 않았던 수정을 다시 올렸습니다: NAME` (re-uploaded an edit that had not been applied to Bitwarden) line
- A PC syncing for the first time has no baseline. Items with equal values get only a baseline, items on one side only are created on the other side, and items with different values keep the more recently modified side
- Items in the Bitwarden `keyring` folder that break the name rule (uppercase letters, digits and `_` after `keyring/`) are not synced, and their count is reported
- If the same name appears more than once, that name is not synced and is reported. Guide the user to keep only one in the Bitwarden app
- If server ciphertext verification (MAC, AES-GCM) fails, sync stops (exit code 1). OS store values do not change. Report it to the user as it is
- Other Bitwarden fields (TOTP, extra URIs, custom fields, attachments) are not synced, and are left as is when the keyring edits the item

## Folder rules
Each device writes only its own file (`<device name>.keyring`). Other devices' files are only read, and the merge result is kept in the OS store, Bitwarden and this PC's file.
For each device file, the last merge baseline (sequence number, value hash) is kept in `folder/base/<device ID>.json` in the config folder, and reconciliation follows the same rules as the table above (the changed side wins; if both changed, the side with the more recent original modification time).

| Situation | Action |
|---|---|
| Both changed to different values | Keep the more recent side with `충돌: NAME 양쪽에서 바뀌어 최근 수정(<기기 이름> 또는 이 PC)을 남겼습니다` (conflict: NAME changed on both sides, kept the most recent edit (<device name> or this PC)). The losing value (password, username) stays in the per-item previous value history of this PC's file, up to the latest 5. On a PC with both connected, it also stays in the Bitwarden password history |
| Missing from a device file (deleted) | Delete if this PC's side is unchanged since the baseline. If changed, keep it with `<기기 이름> 에서 지워졌지만 이 PC에서 바뀐 항목이라 남겼습니다: NAME` (deleted on <device name> but kept because it changed on this PC) |
| Deleted on this PC but changed in a device file | Pull again with `이 PC에서 지워졌지만 <기기 이름> 에서 바뀐 항목이라 다시 받았습니다: NAME` (deleted on this PC but pulled again because it changed on <device name>) |
| First merge without a baseline | If equal, baseline only; if on one side only, create; if different, the more recent side (no `충돌:` line). If this PC's deletion record is more recent, do not create |
| File with a sequence number lower than the last merge | Skip the whole file with `오래된 파일을 건너뛰었습니다: <기기 이름>` |
| File with the same sequence number as the last merge | No change |
| Header or body cannot be read (including a body in the wrong format) / different folder key | Skip only that file and print a line ("Folder lines" above). That device's baseline stays as is |
| Item listed in this PC's store but whose value cannot be read | Neither pull nor delete it, and keep that name's baseline (that device's baseline sequence number is not raised either, so it is judged again once readable). This PC's file keeps the previous item, and no deletion record is created |
| File with this PC's device ID (even with a different name) | Not merged |
| Several files with the same device ID | Only the one with the highest sequence number is merged |
| `KS_` names or names breaking the name rule in other devices' files | Not pulled |
| A name in another device's file collides with a read-only copy on this PC | Not overwritten, with `이름이 겹쳐 받지 않았습니다: NAME` (not pulled because the name collides) |

- This PC's file keeps deletion records (name, deletion time). They are dropped after 90 days
- A file missing from the folder, or a folder that cannot be accessed, is not treated as deletion
- Files are written to a temporary file and then renamed into place (Windows uses `File.Replace`; on some USB or network file systems that do not support it, the file is overwritten)
- If the body has not changed, this PC's file is not rewritten
- Known limitations
  - Bitwarden has no field to carry the original modification time. With two or more internet PCs, conflicts between values that went through Bitwarden are judged by the time they were uploaded to Bitwarden
  - macOS Keychain and Windows Credential Manager modification times have 1-second resolution. A value the user edited in the same second that sync wrote is judged as the value sync wrote
  - If a PC clock is far off, a later edit can lose. The losing value stays in the previous value history

## Other folders (read-only)
Other folders selected in setup's folder selection (e.g. a company shared folder `Work`) are copies downloaded only from Bitwarden into the OS store.
- The name is the Bitwarden item name converted to uppercase and `_` (`github.com` -> `GITHUB_COM`). If it has no letters or digits, `ITEM_<first 8 characters of the ID>`
- If a name collides with a `keyring` folder item, the `keyring` folder wins, and `_2`, `_3` are appended to the other folder's item
- If a copy is edited in the OS store, the next sync reverts it to the Bitwarden value with a `읽기 전용(<폴더>) 항목이라 Bitwarden 값으로 되돌렸습니다` (reverted to the Bitwarden value because it is a read-only (<folder>) item) line. To edit it, edit it in the Bitwarden app
- Even if a copy stays in the OS store after its folder was removed from the selection, or `base.json` is lost, the copy is not uploaded to the `keyring` folder (`읽기 전용 사본이라 Bitwarden keyring 폴더에 올리지 않았습니다: NAME` (not uploaded to the Bitwarden keyring folder because it is a read-only copy)). If not needed, guide the user to delete it from the OS store
- When a folder is removed from the selection or an item disappears from Bitwarden, the copy in the OS store is deleted
- If an item with the same name as a copy already exists in the OS store (an item the user created), it is not overwritten and `이름이 겹쳐 … 받지 않았습니다` (not pulled because the name collides) is reported
- Copies are not written to sync folder files (keeping what leaves for the internal network to the personal `keyring` folder). Adding, editing or deleting copies is not reflected in folder files either
  - A name once received as a copy is excluded through the read-only flag in `orig.json` until that item disappears from the OS store (also on Bitwarden disconnect or a sync that fails midway)
  - Renaming a copy makes the new name a regular item, which goes out to the folder files and the Bitwarden `keyring` folder. If the user tries to rename one, tell them this first

## Automatic sync and automatic pull
If Bitwarden or a sync folder is connected, sync runs without being asked. It can be turned off with `"autoSync": false` in the config file.
- Automatic sync: after save, edit fields, rename and delete (including import and migrate), sync runs and is waited for. The part below `== 자동 동기화 ==` (automatic sync) at the end of the output is its result
  - Report failure and conflict lines as for a "동기화해줘" (sync) result. Even if sync fails, the save, rename or delete is done. The exit code is that operation's result
- Automatic pull: list and `with-keyring` first pull other PCs' changes
  - Sync folder: if another device's file is new or changed (modification time, size; local file check only), sync runs regardless of the interval. A PC with only the folder connected does not pull when there are no new files (the interval rules below do not apply)
  - List (Bitwarden): if the last sync is older than one day, sync and then print the list
  - When the item you look for is missing (no item matches the address; a missing item for `with-keyring`): if the last sync is older than 1 hour, sync and search once more
  - If the item you look for is on this PC, it does not wait and syncs in the background (`뒤에서 받고 있습니다` (pulling in the background))
  - It waits up to 15 seconds. Beyond that, the list is printed as is and sync finishes in the background (result reported on the next list)
  - The result appears below `== 자동 받기 ==` (automatic pull) (standard error on macOS and Linux)
  - If a new item from another PC is needed within that time, reconcile right away with "동기화해줘" (sync)
- The list notice `[agent-keyring 알림] Bitwarden 과 동기화하지 못했습니다 (<시각>): <사유>` (could not sync with Bitwarden (<time>): <reason>) means the last sync failed. A PC with only the folder connected shows `폴더와 동기화하지 못했습니다` (could not sync with the folder)
  - Relay the reason to the user. For unlock required, API key error or missing folder key, guide them to setup in `references/setup.md`; when offline, to the next sync

## Status and disconnecting
```bash
osascript -l JavaScript $D/bw.js status        # macOS: server, account, unlock state, number of synced items, last pull time
osascript -l JavaScript $D/bw.js folders       # macOS: window to select folders to sync
osascript -l JavaScript $D/bw.js disconnect    # macOS: disconnect
$PS $D/windows/kc.ps1 status                   # Windows
$PS $D/windows/kc.ps1 folders                  # Windows (window). kc.ps1 folders Work,Team sets those folders without a window
$PS $D/windows/kc.ps1 disconnect               # Windows
node $D/linux/keyring.js bitwarden status      # Linux (folders and disconnect use the same form)
```
Sync folder:
```bash
osascript -l JavaScript $D/bw.js folder-status                  # macOS: folder, device name, device ID, connection, device count, file list
osascript -l JavaScript $D/bw.js folder-disconnect [--remove-file]   # macOS: disconnect folder sync
$PS $D/windows/kc.ps1 folder-status                             # Windows (folder-disconnect [--remove-file] is the same)
node $D/linux/keyring.js folder status                          # Linux (folder disconnect [--remove-file] is the same)
```
- `folder-status --fresh` (macOS, Windows) prints nothing and returns 0 if there is a new device file, 1 if not. The automatic pull uses it
- Connecting (`folder-connect`, `folder connect`) takes the sync password on standard input, so the AI does not run it directly; it opens the setup window (`references/setup.md`)
- Disconnect only when the user asks. It deletes this PC's internal items (API key, user key, access token), the vault copy, the baseline and the `bitwarden` part of the settings
  - Items in the OS store and in the Bitwarden vault remain. After disconnecting, only the OS store is used, without sync
  - To stop using the API key, guide the user to rotate the API key in the Bitwarden web vault
- The `[해지]` (Disconnect) button on the Bitwarden tab of the setup window does the same
- Disconnecting folder sync ("폴더 동기화 해지해줘", disconnect folder sync) also runs only when the user asks. It deletes this PC's folder key (`keyring/KS_FOLDER_KEY`), the merge baselines and the folder path in the settings
  - OS store items and files in the folder remain. With `--remove-file` (in the setup window's confirmation, `이 PC 파일도 폴더에서 지우기` (Also delete this PC's file from the folder), off by default), only this PC's file is deleted. Ask the user whether to delete it
  - The device ID and device name stay in the settings. Reconnecting uses the same device ID, so an old file left in the folder is recognized as this PC's file
  - Last output line: `키체인의 항목과 폴더 안의 [다른 기기 ]파일은 그대로입니다.` (items in Keychain and [other devices'] files in the folder are unchanged.) (on Windows and Linux only the store name differs)
- If the sync password is forgotten: disconnect folder sync on all PCs, connect one PC with an empty folder and a new sync password, then carry that file over and connect the other PCs. Items remain in each PC's OS store and are combined in the first merge. Changing the sync password is not supported

## Migrating from 2.x sync (age, git, folder)
Since 3.0.0, age-based git and folder sync, PC approval and GitHub login are not supported. Bitwarden and the 3.1.0 sync folder carry items between PCs.
The 3.1.0 sync folder uses a different format (`.keyring`) from 2.x folder sync and does not read the old `secrets.json.age`.
- OS store items on each PC remain. Set up Bitwarden or connect the sync folder on each PC and sync; they are combined by the first sync rules
- The old sync repository's and folder's `secrets.json.age` and `recipients.txt`, and the internal items `keyring/KS_AGE_KEY`, `KS_GH_TOKEN` and `KS_GIT_TOKEN`, are no longer used
  - Before deleting them, confirm that all PCs have synced through Bitwarden or the sync folder. Do not delete them without the user's confirmation
