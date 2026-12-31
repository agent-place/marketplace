# Updates, cleaning up leftovers of old versions, uninstalling the keyring, cleaning up old shell load lines, migrating old items
<!-- Translated from maintenance.ko.md (source). Edit the Korean file first, then update this file. -->

`$D` is `scripts/` in the skill folder, and `$PS` is `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` (start of SKILL.md). Never print or record secret values.

## Updates
**Do not run an automatic check separately.** Only when there is something to report does a line starting with `[agent-keyring 알림]` (agent-keyring notice) get appended to the end of the list output in SKILL.md.
- If there is a notice, tell the user briefly after finishing the current task. If there is none, do nothing. Never apply without the user's consent
- For a new-version notice, do not give installation steps; summarize the changes in 2-3 lines and ask whether to update now in this session. If the answer is yes, run the apply command below (`$D/update.sh`, Windows `$PS $D/windows/update.ps1`) and report the result. If the user declines, do not ask again in this session (the new-version notice can come back once a week)
- Notice contents: the changes of versions changed since last time (once), a new version and its changes (once in the week it was found), old shell load lines (once a week)
- The `만료 지남` (expired) and `만료 임박` (expiring soon) notices come from the expiry date in the item memo. Follow the List section of SKILL.md
- The `Bitwarden 과 동기화하지 못했습니다` (could not sync with Bitwarden) and `폴더와 동기화하지 못했습니다` (could not sync with the folder) notices come from the last sync result. Follow "Automatic sync and automatic pull" in `references/sync.md`
- GitHub is checked only once a week. The list does not wait for the result (it starts a checking process and finishes right away); the result is reported on the next list.
  No schedule is registered and no background process stays. Records: `last-check`, `notified` and `latest-CHANGELOG.md` in macOS `~/.cache/agent-keyring/`, Windows `%LOCALAPPDATA%\agent-keyring\`
- If there is a notice about shell load lines, follow "Cleaning up old shell load lines" in `references/maintenance.md`

Run the following only when the user asks, as in "업데이트 확인해줘" (check for updates) or "스킬 업데이트해줘" (update the skill). In that case, check GitHub right away.
```bash
$D/update.sh --check                   # macOS: compare only
$D/update.sh                           # macOS: apply new version
$PS $D/windows/update.ps1 -Check       # Windows: compare only
$PS $D/windows/update.ps1              # Windows: apply new version
```
- `status` on the first output line: `up-to-date` (latest), `update-available` (new version available), `updated` (applied), `plugin` (could not update automatically, instructions only), `unknown` (check failed)
- If `unknown`, do not report the failed version check and continue the current task (still report "changes applied this time" below)
- Changes: after the first line, the matching version sections are picked from `CHANGELOG.md` in the skill folder and shown. Summarize them for the user
  - `== 이번에 적용된 변경 내역 (<이전> → <현재>) ==` (changes applied this time, previous → current): the version changed since the last check (including plugin auto-updates).
    After finishing the current task, tell the user briefly what changed, and point out `- 올릴 때:` (when upgrading) and `- 정리:` (cleanup) lines separately as to-dos (for `- 정리:`, see "Cleaning up leftovers of old versions" below)
  - `== 새 버전 변경 내역 (<현재> → <최신>) ==` (changes in the new version, current → latest): with the new-version notice, summarize what changes and ask whether to apply
  - `== 적용한 변경 내역 (<이전> → <최신>) ==` (applied changes, previous → latest): right after applying. Report what changed and the `- 올릴 때:` and `- 정리:` to-dos
  - The last seen version is kept in macOS `~/.cache/agent-keyring/seen-version`, Windows `%LOCALAPPDATA%\agent-keyring\seen-version`
- The full changes per version are in `CHANGELOG.md` in the skill folder. When releasing a new version, add a section at the top of this file
- A manual install (`~/.claude/skills/agent-keyring`, etc.) replaces the skill folder with the latest version from GitHub. The previous version is kept outside the skill folder
  (macOS `~/.cache/agent-keyring/backup/<version>`, Windows `%LOCALAPPDATA%\agent-keyring\backup\<version>`)
- For a Claude Code plugin install, the apply command updates by running `claude plugin marketplace update <marketplace>` and `claude plugin update agent-keyring@<marketplace>` (files in the plugin cache are not changed directly). Along with output `status=updated`, tell the user that Claude Code must be restarted to apply it (the current session is the previous version). Claude Code may ask for permission to run the commands
  - If the `claude` command is missing or fails, `status=plugin` is printed with the reason and how to update from `/plugin`. Relay those instructions
- Codex `/plugins` and Antigravity `agy plugin` installs are not changed; relay that agent's update method shown in the output
- When run from the Claude Code plugin cache, list and update checks delete version folders lower than this version. Folders whose version is used by a live process (`.in_use`) or pointed to by the install info are kept and checked again next time
- An install made with Gemini CLI's `gemini skills install` (`~/.gemini/skills/agent-keyring`) has no separate update command, so replace the skill folder with the latest version as with a manual install
- The config file and saved items are not changed. After applying, it takes effect from a new shell

## Cleaning up leftovers of old versions
After upgrading, clean up the files and processes that old versions left behind. Run it when the user asks, as in "구버전 정리해줘" (clean up old versions), or when the applied changes contain a `- 정리:` line.
First find the targets below and show them as a list, and delete only what the user agrees to. Secret values are not read (for the keychain, only item names are checked).

**1. Old version folders in the plugin cache**
- Location: `~/.claude/plugins/cache/<marketplace>/agent-keyring/<version>/` (Windows `%USERPROFILE%\.claude\plugins\cache\...`)
- Folders to keep: the folder that `installPath` in `~/.claude/plugins/installed_plugins.json` points to, and the skill folder currently running
- The other version folders are deleted automatically at list and update checks ("Updates" above). A folder that still remains is there because a process in `.in_use/<PID>` is alive
  ```bash
  ls -d ~/.claude/plugins/cache/*/agent-keyring/*/
  grep -o '"installPath": *"[^"]*agent-keyring[^"]*"' ~/.claude/plugins/installed_plugins.json
  ls <version folder>/.in_use/ 2>/dev/null           # the file names are PIDs
  ps -p <PID> -o pid=,comm=                          # the executable of that PID
  ```
- A PID in `.in_use` is a process that loaded that version. It may be Claude Code or another agent or tool. Show the executable path as is and say "if you end or restart this program, the folder is deleted at the next list or update check". Do not delete the folder of a live process
- For a folder that remains although all PIDs have ended, get the user's consent and delete it with `rm -rf`

**2. Leftovers of 2.x sync (age, git)**
Not used since 3.0.0 ("Migrating from 2.x sync" in `references/sync.md`). First check that every PC has synced with Bitwarden or a sync folder.
- Files: `sync-repo/`, `sync-base.age` and `config.json.bak-2x-sync` in the config folder (`~/.config/agent-keyring/`, Windows `%APPDATA%\agent-keyring\`)
- Keychain and credential items: `keyring/KS_AGE_KEY`, `keyring/KS_GH_TOKEN`, `keyring/KS_GIT_TOKEN`
  ```bash
  ls -d ~/.config/agent-keyring/{sync-repo,sync-base.age,config.json.bak-2x-sync} 2>/dev/null
  for n in KS_AGE_KEY KS_GH_TOKEN KS_GIT_TOKEN; do security find-generic-password -s "keyring/$n" >/dev/null 2>&1 && echo "keyring/$n"; done
  ```
- On Windows, check the target names with `cmdkey /list | findstr KS_`
- Internal items (`KS_`) are not handled by the keyring delete command. With consent, delete files with `rm -rf` (Windows `Remove-Item -Recurse`) and items with the OS tools: macOS `security delete-generic-password -s "keyring/<name>"`, Windows `cmdkey /delete:<target name shown in the list>`
- `secrets.json.age` and `recipients.txt` in the old git repository or shared folder are deleted by the owner of that repository or folder. Only tell them the location

**3. Resident programs of old versions**
The lock resident program does not change by itself when the version is upgraded. A resident program started from an old version folder runs the old code until it locks or ends, and that folder stays too.
  ```bash
  pgrep -fl 'agent-keyring/.*(MacOS/keyring|MacOS/ksagent|mac/ksagent) (serve|phone-serve)'   # macOS
  pgrep -fl 'agent-keyring/.*linux/lib/(agent|phone)\.js'                                      # Linux
  ```
- If the version in the printed path differs from the current skill folder, it is an old resident program. With consent, end it: on macOS with `<that path> quit` (the old name `ksagent` works the same), on Linux with `node $D/linux/keyring.js lock`, and if it still remains, `kill <PID>`
- Ending it locks the keyring. The next command that needs a value starts the new version's resident program (macOS Touch ID, Linux PIN)

After cleaning up, report one line each on what was deleted and what was kept (with the reason for keeping).

**The `- 정리:` line in the changes**
When a new version leaves files, items or processes made by a previous version, the CHANGELOG section for that version gets a `- 정리:` line with the target and how to check it. If an applied change has this line, point it out as a to-do like the `- 올릴 때:` line, check as in the steps above, and clean up after getting consent.

## Uninstalling the keyring (removing the plugin or skill)
No hook runs when a plugin is removed, so run the cleanup command before removing it. If it is removed while the lock is on, values stay as ciphertext (`ks1:`).
```bash
osascript -l JavaScript $D/bw.js uninstall     # macOS (timeout 600000)
node $D/linux/keyring.js uninstall             # Linux
$PS $D/windows/kc.ps1 uninstall                # Windows
```
1. Tell the user you are running the cleanup command, then run it. It starts only when the user chooses [진행] (Proceed) in the confirmation window (a terminal screen on Linux). The AI does not choose for the user
   - The checkbox `동기화 연결 정보와 설정도 지우기` (Also delete sync connections and settings) is off by default (kept). Windows asks with [Yes] delete, [No] keep
2. It turns the lock off and restores every value. If locked, it asks for approval (Touch ID, Windows Hello or the PIN). Then it disconnects git everywhere and ends the resident program
   - Windows has no git connection. If approval is not given, it exits with 6 and prints a line with `지우지 마십시오` (do not remove). Do not remove the plugin then
3. When `정리를 마쳤습니다. 이제 삭제할 수 있습니다: ...` (cleanup finished, it can be removed now) appears with exit code 0, tell the user and run the removal command on that line
   - With any other exit code, do not remove the plugin. Report the output as it is. `정리를 멈췄습니다` (cleanup stopped) means some items could not be restored
   - macOS refuses in an SSH session (run it at the Mac). On Linux without a terminal to show, it exits with 3 and prints the command for the user to run
- Saved items (`keyring/`) are not deleted and work again after reinstalling. If the user wants the items gone too, explain deleting them one by one before the cleanup ("Delete" in SKILL.md), and that with sync connected they are also deleted from other devices and Bitwarden
- There is one keyring per device. If the user will keep using it from another agent such as Codex, say so first (the cleanup also turns off the lock and git connections there)
- `저장소를 찾지 못해 건너뜀` (repository not found, skipped) means a connected repository was moved or deleted. For a moved one, run `$D/git.sh disconnect NAME` inside it. The connection file (`git-credential.sh`) is kept
- `설정 폴더에 남긴 파일` (files left in the settings folder) are files the skill did not create or that are needed to read saved items (Linux `config.json`, `store.key`). Deleting `store.key` makes items in the encrypted file store unreadable
- If the plugin was already removed without the cleanup: reinstall it on the same device, run the cleanup command, then remove it. The lock key information (`keyring/KS_LOCK`) stays in the store, so the values can be recovered

## Cleaning up old shell load lines (when upgraded from 2.1.x or earlier)
2.1.x and earlier put load code in `~/.zshrc` and the PowerShell profile that loaded all items into environment variables at shell startup.
Since 2.2.0 that code does nothing (empty `load-env`), but remove it rather than leave it. It is the user's shell config file, so do not change it without asking.
- If a list notice or update check output shows `예전 셸 연동 코드가 … 에 남아 있음` (old shell integration code remains in …),
  after finishing the current task, show the user that file and line and ask two things: whether to delete it, and whether to back it up first
- Run the cleanup script according to the answers. Without a backup choice, it does not delete and ends with exit code 2
  ```bash
  $D/clean-shell.sh --check                     # macOS: find only (~/.zshrc)
  $D/clean-shell.sh --backup                    # macOS: back up to ~/.zshrc.bak-agent-keyring and delete
  $D/clean-shell.sh --no-backup                 # macOS: delete without backup
  $PS $D/windows/clean-shell.ps1 -Check         # Windows: find only (PowerShell 5.1 and 7 profiles)
  $PS $D/windows/clean-shell.ps1 -Backup        # Windows: back up to <profile>.bak-agent-keyring and delete
  $PS $D/windows/clean-shell.ps1 -NoBackup      # Windows: delete without backup
  ```
- First output line: `shell=clean` (none), `shell=found` (present), `shell=cleaned` (deleted), `shell=manual` (only lines that must be deleted by hand remain)
- How it deletes: not by range (from start marker to end marker). It finds only the parts identical, character for character, to code old versions added, and removes them
  - Marker lines (`# >>> agent-keyring >>>`, `# <<< agent-keyring <<<`, old name `keychain-secrets`) are deleted line by line. Other lines between the markers stay
  - Load code (the one-line loader on macOS, the five-line loader on Windows) is deleted by itself. On macOS, other code on the same line stays
- Load lines whose characters differ (edited by hand) could break syntax if deleted, so they are left alone and only their location is reported with `shell=manual`. Guide the user to delete those lines themselves
- Even after deletion, terminals already open keep the old environment variables. Tell the user they disappear only after reopening the terminal (and agents started in it)

## Migrating from old names and prefixes
Since 2.0.0 the skill name changed from `keychain-secrets` to `agent-keyring`, and the item prefix to `keyring/`.
Items with the old prefixes `aisecrets/` (1.3.0) and `env/` (1.2.0 and earlier) are still read as is, so they work even before migration. If the same name exists more than once, the order of use is `keyring/`, `aisecrets/`, `env/`.
Run on requests such as "옮겨줘" (migrate) or "예전 항목 정리해줘" (clean up old items). Show the targets first with `--dry-run` (Windows `-DryRun`), then migrate.
```bash
$D/migrate.sh --dry-run                        # macOS: targets only
$D/migrate.sh                                  # macOS: migrate
$PS $D/windows/kc.ps1 migrate -DryRun          # Windows: targets only
$PS $D/windows/kc.ps1 migrate                  # Windows: migrate
```
- The old item is deleted only after the new item is confirmed as saved. If `keyring/` has the same name with a different value, it is left alone and reported
- Save, rename, delete and sync also clean up the old-prefix side of that item (saving moves it to `keyring/`)
- Bitwarden sync treats old-prefix items under the same name. They are uploaded to Bitwarden as `keyring/NAME`
- If only the old-name config folder (`keychain-secrets`) exists, it is moved to the new name on first run
