# Updates, cleaning up old shell load lines, migrating old items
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
    After finishing the current task, tell the user briefly what changed, and point out `- 올릴 때:` (when upgrading) lines separately as to-dos
  - `== 새 버전 변경 내역 (<현재> → <최신>) ==` (changes in the new version, current → latest): with the new-version notice, summarize what changes and ask whether to apply
  - `== 적용한 변경 내역 (<이전> → <최신>) ==` (applied changes, previous → latest): right after applying. Report what changed and the `- 올릴 때:` to-dos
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
