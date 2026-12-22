# Importing plaintext secrets
<!-- Translated from import.ko.md (source). Edit the Korean file first, then update this file. -->

`$D` is `scripts/` in the skill folder, and `$PS` is `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` (start of SKILL.md). Never print or record secret values.

Moves usernames, passwords and tokens written in plaintext files such as `.env` into keyring items. The script reads the file and puts the values straight into the store, so the values do not pass through the AI.
The AI does not read (`cat`, file read tools) or print the values in these files. For the list, look only at the scan output below (names, lengths).

## Target files
| File | Kind | Suggested name | How it is removed from the source |
|---|---|---|---|
| `.env`, `.env.*` (current folder; excluding `.example`, `.sample`, `.template`, `.dist`, `.defaults`) | Variables whose name contains PASS, PWD, SECRET, TOKEN, API_KEY, ACCESS_KEY, PRIVATE_KEY, AUTH or CREDENTIAL; URLs containing a username and password (`postgres://u:p@host/db`) | The variable name without `_TOKEN`, `_PASSWORD`, `_URL`, etc. `_USER` and `_URL` variables with the same prefix are used as username and website | The line is replaced with the comment `# 변수: agent-keyring 으로 옮김 (keyring/NAME)` (`변수` is the variable name; "moved to agent-keyring") |
| `~/.netrc` (Windows `%USERPROFILE%\_netrc`, `.netrc`) | login and password per `machine` | Host name (`api.example.com` → `API_EXAMPLE_COM`); `default` becomes `NETRC_DEFAULT` | Only `password value` is removed |
| `~/.pgpass` (Windows `%APPDATA%\postgresql\pgpass.conf`) | host:port:db:user:password per line | `PG_<host>_<DB>` | The line is deleted |
| `~/.aws/credentials` | Access key ID (username) and secret access key (password) per profile | `AWS_<profile>` | The secret access key line is deleted |
| `~/.git-credentials` | `https://user:pw@host` lines | `GIT_<host>` | The line is deleted |

- Multi-line values, values that point to another variable such as `$OTHER`, and setting values such as `true` or numbers are not moved
- Pass other files with `--file` (Windows `-Path file;file`). The kind is decided by file name; other names are read in `.env` format

## Steps
1. Scan. No values are shown
   ```bash
   $D/import.sh scan                                   # macOS (default files in the current folder and home folder)
   $D/import.sh --file ./config/.env.local scan        # macOS (given file)
   $PS $D/windows/import.ps1 scan                      # Windows
   $PS $D/windows/import.ps1 scan -Path '.\config\.env.local'
   ```
   Output: number, suggested name, username, website, source (file:line), value length and state (`새 항목` (new item), `이미 있음` (already exists)), separated by tabs
2. Show it as a table and ask the user
   - Which numbers to move, and names to change (if a suggested name is awkward, suggest a name. `이미 있음` is skipped unless given another name)
   - Whether to remove the values from the source file, and if so, whether to keep a backup (the backup contains the original values as is)
3. Move. Rename with `number=name`
   ```bash
   $D/import.sh apply 1 2=JIRA_CLOUD                                 # macOS: save only (source kept)
   $D/import.sh apply --remove-source --backup 1 2=JIRA_CLOUD        # macOS: save, then remove from source, keep backup
   $D/import.sh apply --remove-source --no-backup 1                  # macOS: remove without backup
   $PS $D/windows/import.ps1 apply 1 2=JIRA_CLOUD                     # Windows
   $PS $D/windows/import.ps1 apply -RemoveSource -Backup 1 2=JIRA_CLOUD
   ```
   - If you passed `--file` or `-Path` to scan, pass the same to apply (so the numbers refer to the same list)
   - Only items confirmed as saved are removed from the source. Failed or skipped items stay in the source
   - When removing from the source, always pass the backup choice (`--backup`, `--no-backup`; Windows `-Backup`, `-NoBackup`). Without it, exit code 2
   - The backup is `<file>.bak-agent-keyring` next to the source (with a timestamp appended if it already exists). If a backup was kept, tell the user to delete it after checking
   - Exit codes: 0 success, 1 at least one failed or skipped, 2 usage error
4. Tell the user what comes next
   - Programs that used the values removed from the source must now get them from the keyring. Example: run an app that read `.env` as `$D/with-keyring.sh JIRA,DATABASE <run command>`
   - For tools that used git, netrc or pgpass, each tool's default method (credential helper, etc.) comes first (Priority section of SKILL.md). Before removing from the source, confirm with the user that the tool logs in by another method
   - If `.env` was ever pushed to git, the values remain in the history. Recommend issuing new values (rotating) for them

## Rules
- Do not apply without a scan. Move only the numbers the user chose
- Delete source files or backups only after the user confirms
- The memo of a moved item contains its source (`.env 의 JIRA_API_TOKEN 에서 옮김`, moved from JIRA_API_TOKEN in .env). If you know the purpose and authentication method, guide the user to open the input window with the same title and complete the memo
