# agent-keyring Sync

[한국어](sync.md) | **English**

[Back to README](../README.en.md)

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

## Setup

The setup window opens when the agent is asked "Set up the keyring", "Connect Bitwarden" or "Connect folder sync", or with the gear button at the top right of the save window.

The setup window has a Bitwarden tab and a Folder tab. On a PC connected only to a sync folder, the Folder tab opens first; otherwise the Bitwarden tab opens first.

Once Bitwarden is connected, the bottom of the Bitwarden tab shows `Sync folders` [Choose...]. The Bitwarden folders to sync are picked with this button, and the choice is saved right away ([Other folders (read-only)](#other-folders-read-only)).

- [Save] saves and connects the current tab only
- [Disconnect] appears only on a connected tab ([Disconnecting](#disconnecting))
- Password fields on a connected tab are empty
  - To keep the passwords, the user must save with them empty (only the other fields are updated)

**macOS, Bitwarden tab (Windows has the same layout)**

<img src="../images/setup-macos-en.png" width="580" alt="Bitwarden tab of the macOS Keyring Sync window: Bitwarden and Folder tab buttons at the top, the "View API key in the Bitwarden web vault (Settings > Security > Keys)" link, Server URL, client_id, client_secret and Master password fields, last sync time, and Disconnect, Close and Save buttons">

**macOS, Folder tab (Windows has the same layout)**

<img src="../images/setup-macos-folder-en.png" width="580" alt="Folder tab of the macOS Keyring Sync window: Bitwarden and Folder tab buttons at the top, Folder field with a Choose... button, Device name, Sync password and Confirm password fields, connection status, and Close and Save buttons">

**Linux, Bitwarden tab (terminal screen)**

<img src="../images/setup-linux-en.png" width="640" alt="Bitwarden tab of the Linux Keyring Sync window: Bitwarden and Folder tab header at the top of the terminal screen, the "View API key in the Bitwarden web vault (Settings > Security > Keys)" link, Server URL, client_id, client_secret and Master password fields, and Save, Close and Disconnect buttons">

**Linux, Folder tab (terminal screen)**

<img src="../images/setup-linux-folder-en.png" width="640" alt="Folder tab of the Linux Keyring Sync window: Bitwarden and Folder tab header at the top of the terminal screen, Folder, Device name, Sync password and Confirm password fields, connection status, and Save and Close buttons">

On the Linux screen, the left and right arrow keys switch tabs while the cursor is on the tab header.

Setup works without the official `bw` CLI. macOS and Windows need no Node.js install, and Linux needs no tools beyond the node used for the keyring commands ([Linux guide](linux.en.md#requirements)).

When setup is complete, the following values are stored on the PC. The configuration folder is `~/.config/agent-keyring/` on macOS and Linux, and `%APPDATA%\agent-keyring\` on Windows.

| Stored value | Location | Description |
|---|---|---|
| Personal API key (client_id, client_secret) | `keyring/KS_BW_API` item in the OS store | Used to log in to Bitwarden |
| Vault decryption key | `keyring/KS_BW_KEY` item in the OS store | The key unlocked once with the master password<br>Used to decrypt vault items during sync<br>The master password itself is not stored |
| Login token | `keyring/KS_BW_TOKEN` item in the OS store | Reused until it expires |
| Folder key | `keyring/KS_FOLDER_KEY` item in the OS store | The key that encrypts folder files<br>The sync password itself is not stored |
| Server URL, other folders to receive ([Other folders (read-only)](#other-folders-read-only)) | `config.json` in the configuration folder (`bitwarden` section) | |
| Folder path, device name, device ID | `config.json` in the configuration folder (`folder` section) | The device ID remains after disconnecting ([Disconnecting](#disconnecting)) |
| Copy of items received from Bitwarden | `bitwarden/vault.json` in the configuration folder | Stored still encrypted<br>No plaintext values |
| Last Bitwarden sync record | `bitwarden/base.json` in the configuration folder | Records each item's ID, modification time and value hash<br>Used at the next sync to tell which side changed<br>No plaintext values |
| Original modification time record | `orig.json` in the configuration folder | For each item that sync wrote to the OS store, the OS store modification time and the value's original modification time<br>Used to resolve conflicts ([Sync rules](#sync-rules))<br>No plaintext values |
| Folder sync records | `folder/` in the configuration folder | `lock.json` (folder key wrapped with the password), `self.keyring` (copy of this PC's file), `base/<device ID>.json` (last merge baseline per device file, value hashes), `last-in` (modification time and size of the folder files last read)<br>No plaintext values |

## Running sync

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
- To disable automatic sync and automatic receive, `"autoSync": false` must be added to `config.json` in the configuration folder ([Setup](#setup))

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

## Sync rules

For each sync target (Bitwarden, each device file in the folder), each PC keeps the state at which they were last in sync (the baseline) and reconciles changes made on either side since then. No source has a fixed priority; the side that changed since the baseline wins.

| Situation | Result |
|---|---|
| Item added or changed on one side only | Applied to the other side |
| Item changed differently on both sides | The value with the more recent original modification time is kept (`충돌:` (conflict) line)<br>The losing value remains in Bitwarden's password history and in the folder file's previous-value history ([Folder sync rules](#folder-sync-rules)) |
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

## Other folders (read-only)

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

## Connecting folder sync

Please fill in the following fields on the Folder tab of the setup window and click [Save].

| Field | What to enter |
|---|---|
| Folder | Path of the sync folder<br>The default is `~/agent-keyring` (Windows: `%USERPROFILE%\agent-keyring`); if the folder does not exist, it is created on save |
| Device name | Used as this PC's file name (`<device name>.keyring`)<br>Pre-filled with the computer name<br>Characters other than letters, digits, `.`, `_` and `-` become `_` in the file name |
| Sync password | At least 12 characters<br>Used to wrap the folder key |
| Confirm password | Shown only when the folder has no `.keyring` files<br>The first PC to connect sets a new sync password |

If the folder contains other devices' files, the sync password is verified against them. If a file with the same name belongs to another device, a prompt asks for a different device name.

If a PC connects with an empty folder, a new folder key is created even with the same sync password, and the two PCs skip each other's files. So from the second PC on, please copy the first PC's file into that PC's sync folder before connecting.

If a PC has already connected with an empty folder (`다른 동기화 암호로 만든 파일을 건너뛰었습니다:` line, "skipped a file made with a different sync password"), please disconnect the PC that connected later with "Also delete this PC's file from the folder" selected ([Disconnecting](#disconnecting)), copy the first PC's file, and connect again.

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

## Moving files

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

## Folder sync rules

The [sync rules](#sync-rules) also apply to the sync folder. The following rules apply only to the folder.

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
| Item name in another device's file collides with a read-only copy ([Other folders (read-only)](#other-folders-read-only)) on this PC | The copy is not overwritten (`이름이 겹쳐 받지 않았습니다:` line, "not received because the name collides") |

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

## Disconnecting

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

## Lost sync password

Changing the sync password is not supported, so if the sync password is lost or needs changing, please reconnect as follows.

1. Disconnect folder sync on every PC
   - Items remain in each PC's OS store
2. Pick an empty folder and connect one PC with a new sync password
3. Copy that PC's file into the other PCs' sync folders, then connect them with the same sync password
   - The first merge combines the items of every PC

If files made with the old sync password remain in the folder, the `다른 동기화 암호로 만든 파일을 건너뛰었습니다:` line ("skipped a file made with a different sync password") is shown; please delete those files.

## Known limitations and performance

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

## Migrating from 2.x sync

Since 3.0.0, the age-encryption-based sync via git, Google Drive and iCloud Drive, PC approval and GitHub login are no longer supported.

The sync folder in 3.1.0 uses a different file format from 2.x folder sync and does not read the old file (`secrets.json.age`).

To migrate from the old sync, please follow these steps.

1. Update every PC to 3.0.0 or later
   - Items in each PC's OS store are kept
2. On each PC, set up Bitwarden or connect a sync folder, and sync
   - The first sync combines the PC's items with the items in the sync target
3. After every PC has synced, delete the old sync repository or folder (`secrets.json.age`, `recipients.txt`)
   - The old internal items (`keyring/KS_AGE_KEY`, `KS_GH_TOKEN`, `KS_GIT_TOKEN`) can also be deleted
