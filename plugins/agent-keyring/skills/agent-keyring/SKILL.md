---
name: agent-keyring
description: Agent keyring. When login automation (terminal DB/API/git, browser login fields, app logins) lacks working default auth (autofill, logged-in session, SSO, gh auth, git credentials, SSH keys), or the user asks for the keyring, use IDs, passwords and tokens without exposing them in chat. Also save, look up, rename, delete and copy them to the clipboard in the OS store (macOS Keychain, Windows Credential Manager, Linux Secret Service), sync with Bitwarden (optional) or with offline PCs via an encrypted sync folder (optional), and import secrets from plaintext files (.env, .netrc). Triggers: "에이전트 키링", "키링", "키링에 저장해줘", "토큰 저장해줘", "키링 목록", "비밀 값 지워줘", ".env 비밀 값 옮겨줘", "키링 동기화해줘", "폴더 동기화 연결해줘", "내부망 PC 에서 키링 쓰기", "키링 잠금 켜줘", "키링 잠금 해제", "키링 암호 복사해줘", "키링 삭제해줘" (save to keyring, save token, list keyring, delete secret, move .env secrets, sync keyring, connect folder sync, keyring on internal PC, lock keyring, unlock keyring, uninstall keyring); also Jira, GitHub, DB, internal-system work when other auth fails
---
<!-- Translated from SKILL.ko.md (source). Edit the Korean file first, then update this file. -->

# agent-keyring (Agent Keyring)

Users call this skill **agent keyring** ("에이전트 키링", or "키링" for short). When the user says things like "에이전트 키링에 저장해줘" (save to the agent keyring), "키링 목록" (keyring list) or "키링 동기화" (keyring sync), follow the matching section of this skill (Save, List, Sync, etc.). Use this name when talking to the user, too.

The core of this skill is letting the AI fetch usernames and passwords safely during login automation (terminal, browser, app).
Safely means the value goes straight from the store to where it is entered (command, input field) and never stays in the AI's conversation, tool arguments, output or logs.

## Response language
If the user asks for a reply language in the conversation (e.g. "reply in English"), reply in that language. Otherwise reply in the language of the OS locale.
Decide the locale-based language once per session, with the same rule as the save window and setup window.
- Locale value
  - macOS: the first preferred language (first value of `defaults read -g AppleLanguages`)
  - Windows: the Windows display language (output of `$PS $D/windows/kc.ps1 locale`, the user's default UI language). Do not use PowerShell `Get-UICulture` (Windows PowerShell 5.1 can return `en-US` even on Korean Windows)
  - Linux and Termux: the first non-empty value of `LC_ALL`, `LC_MESSAGES`, `LANG`
- If the environment variable `AGENT_KEYRING_LANG` is `ko` or `en`, use that language (Korean or English) instead of the locale value
- If the locale value is `ko` (`ko-KR`, `ko_KR.UTF-8`, etc.), empty, `C` or `POSIX`, or starts with `C.` (e.g. `C.UTF-8`), reply in Korean. Otherwise reply in the language of the locale value (e.g. English for `en-US`)
- By the same rule, the save window and setup window are shown in Korean when the result is Korean, and in English otherwise. A reply language asked for in the conversation does not change the window language
- Script output lines are Korean regardless of locale. Relay them to the user in the reply language. Do not translate or change values, item names or commands
- "As they are" (and "as is" for output) in this document means keeping the content (item names, usernames, websites, counts, paths, times) without changing or dropping any of it. Word the sentences in the reply language
- Never print, write to files, log or put in the conversation the value (password), whatever language you reply in

## Priority (other authentication methods first)
The keyring is a fallback. If the tool or agent you are working with has a default authentication method, use it first.
- Browser: autofill from the password manager installed in that browser (Bitwarden extension, built-in browser password manager), an existing logged-in session or cookies, SSO, passkeys
  - If Bitwarden is connected, keyring items are also in the vault's `keyring` folder, so the browser's Bitwarden extension autofill already fills keyring values. The value does not pass through the AI
  - A browser used for automation may have its own data folder, separate from the everyday browser, and may not be synced. The method above works only after the Bitwarden extension is installed and logged in on that browser profile
- Terminal: `gh auth`, git credential helpers, SSH keys and ssh-agent, the CLI's own login (`aws sso login`, `gcloud auth`, etc.), authentication settings already in the project

Use the keyring only in these cases.
- None of the methods above exists, or one was tried and did not log in (autofill is empty, the page stays on the login screen, 401, "authentication failed")
- The user asked for the keyring (e.g. "키링으로 로그인해", "log in with the keyring")
- The memo of the item to use contains `우선 사용` (use first). For that item's website and purpose, use the keyring first

Do not ask the user whether to use another method. Try it first; if it fails, switch to the keyring and say so in one line
(e.g. "Bitwarden extension autofill is empty, so using keyring item GITHUB"). If the keyring has no matching item either, follow "Save on demand" below.

Secret values are stored in the OS store. On macOS this is a generic password item in the login keychain; on Windows, a generic credential in Credential Manager.
When Bitwarden is connected, the same items are also synced, encrypted, to the `keyring` folder of the Bitwarden vault (`references/sync.md`).
When a sync folder is connected, each device writes an encrypted file (`<device name>.keyring`) to that folder and reads the other devices' files to reconcile. The user carries the files to and from internal-network PCs (USB, network transfer system).
Do not write values to shell settings or files. Do not load them into environment variables at shell startup either (2.2.0 and later).
Only when running a command that needs a secret value, read just the items that task needs from the store and put them into that one command as environment variables (Use section below). They disappear when the command ends.

This document is shared by agents that can run shell commands, such as Claude Code, Codex, Antigravity and Gemini CLI.
The scripts are in `scripts/` of this skill folder (the folder containing this SKILL.md, Claude Code's Base directory) (`$D` below).
Paths differ by installation method and version, so do not use a fixed path. Determine the OS with `uname` in a POSIX shell.
- `Darwin`: macOS, `scripts/`. For the keyring lock (Touch ID), see `references/macos-lock.md`
- `MINGW*`, `MSYS*`: Windows Git Bash, `scripts/windows/`. Treat it as Windows even if only PowerShell can run
- `Linux` (including Termux): `node $D/linux/keyring.js <command>`. Commands and output are the same as on macOS. Read `references/linux.md` first (includes the Linux-only PIN lock)

Run Windows PowerShell scripts with `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <script>` (`$PS` below).

## Item fields
A store item holds the same fields as the new password window of a password app.

| Field | macOS Keychain | Windows credential | Rule |
|---|---|---|---|
| Title | service name, label | target name | `keyring/<NAME>`. `NAME` is uppercase letters, digits and `_`, one per service (e.g. `keyring/GITHUB`). One item per name |
| Username | account | user name | The login ID used with it. If none, the OS user name |
| Password | password | credential blob (UTF-8) | Token or password. Any character is allowed. Long values are split into `<title>~2`, `~3` ... (1,200-byte chunks on macOS, 2,560-byte chunks on Windows) |
| Website | generic attribute (`-G`) | attribute `url` | Where the value is sent. Send it only to this host. 256 bytes or less (both OSes) |
| Memo | comment (`-j`) | comment | How to use this item and its constraints. Read and follow it before use (Memo section below). No secrets. 256 characters or less (both OSes) |

A `keyring/<NAME>` item can be passed to a command by name alone, without registration. No per-service setup.
- Variables created: `<NAME>_USER` = username, `<NAME>_PW` = password, `<NAME>_URL` = website, `<NAME>_MEMO` = memo (website and memo only when present)
- Example: `keyring/GITHUB` → `GITHUB_USER`, `GITHUB_PW`; `keyring/DEV_DB` → `DEV_DB_USER`, `DEV_DB_PW`, `DEV_DB_URL`
- Nothing is registered at shell startup. Load lines that 2.1.x and earlier added to `~/.zshrc` or the PowerShell profile do nothing (cleanup: `references/maintenance.md`)

Never print, write to files, log or put in the conversation the value (password). If you need to check it, look only at its length or the exit code. If the user wants to see a value, use Copy to clipboard below.

## Other tasks (documents to read when needed)
For the requests and situations below, read the matching document in the skill folder first and follow it.

| Request or situation | Document |
|---|---|
| "셋업해줘" (set up), "Bitwarden 연결해줘" (connect Bitwarden), "폴더 동기화 연결해줘" (connect folder sync), "내부망 PC 연결" (connect internal-network PC), "동기화 설정" (sync settings), "동기화할 폴더 바꿔줘" (change folders to sync), sync stopped with `잠금 해제가 필요합니다` (unlock required) or `로그인에 실패했습니다` (login failed) | `references/setup.md` |
| "동기화해줘" (sync), "Bitwarden 연결 해지해줘" (disconnect Bitwarden), "폴더 동기화 해지해줘" (disconnect folder sync), "동기화 폴더 상태" (sync folder status), lost sync password, output of sync, automatic sync or automatic pull (including folder lines and the device file list), list notice `Bitwarden 과 동기화하지 못했습니다` / `폴더와 동기화하지 못했습니다` (could not sync with Bitwarden / with the folder), migrating from 2.x (age, git) sync | `references/sync.md` |
| macOS: "키링 잠금 켜줘" (turn on keyring lock), "키링 잠가줘" (lock the keyring), "키링 잠금 해제" (unlock the keyring), "잠금 상태" (lock status), "폰 승인 등록해줘" (register phone approval), "폰 승인 지워줘" (remove phone approval), "새 Mac 으로 옮겼어" (I moved to a new Mac), a command ended with exit code 6, `잠겨 있어 동기화를 건너뜀` (skipped sync because locked) on list standard error | `references/macos-lock.md` |
| Linux: "키링 잠금 켜줘" (turn on keyring lock), "키링 잠가줘" (lock the keyring), "키링 잠금 해제" (unlock the keyring), "잠금 상태" (lock status), "폰 승인 등록해줘" (register phone approval), "폰 승인 지워줘" (remove phone approval), "PIN 을 잊었어" (I forgot the PIN), a Linux command ended with exit code 6, `잠겨 있어 동기화를 건너뜀` (skipped sync because locked) or `N시간 뒤 잠김` (locks in N hours) on list standard error | "PIN lock" in `references/linux.md` |
| Windows: "키링 잠금 켜줘" (turn on keyring lock), "키링 잠가줘" (lock the keyring), "키링 잠금 해제" (unlock the keyring), "잠금 상태" (lock status), "폰 승인 등록해줘" (register phone approval), "폰 승인 지워줘" (remove phone approval), "PIN 을 잊었어" (I forgot the PIN), a Windows command ended with exit code 6, `잠겨 있어 동기화를 건너뜀` (skipped sync because locked) | `references/windows-lock.md` |
| "업데이트 확인해줘" (check for updates), "스킬 업데이트해줘" (update the skill), "구버전 정리해줘" (clean up old versions), cleaning up leftovers of old versions (cache folders, 2.x sync files, old resident programs), cleaning up shell load lines, migrating items with old names or prefixes (`aisecrets/`, `env/`) | `references/maintenance.md` |
| "키링 삭제해줘" (uninstall the keyring), "키링 플러그인 지워줘" (remove the keyring plugin), "키링 그만 쓸래" (I want to stop using the keyring) - removing the skill or plugin, not one item; the plugin was removed while locked and then reinstalled | "Uninstalling the keyring (removing the plugin or skill)" in `references/maintenance.md` |
| ".env 비밀 값 옮겨줘" (move .env secrets), "평문 비밀 정리해줘" (clean up plaintext secrets), noticing during a task that `.env`, `.netrc`, `.pgpass`, `~/.aws/credentials` or `~/.git-credentials` holds a secret in plaintext | `references/import.md` |

- If the list output ends with a line starting with `[agent-keyring 알림]` (agent-keyring notice), tell the user briefly after finishing the current task. For a new-version notice, instead of giving installation steps, ask whether to update now in this session, and run the apply command if the user agrees. Never apply an update without the user's consent (`references/maintenance.md`)
- Before removing this plugin or skill with `claude plugin uninstall agent-keyring` or any other way, always run the cleanup command (`uninstall`) first, and remove it only after `정리를 마쳤습니다` (cleanup finished) appears. If it is removed while the lock is on, saved values stay as ciphertext and cannot be read
- Connecting sync (Bitwarden, sync folder) is optional. Without it, only the OS store is used and every section below works the same
- Report sync output lines with `충돌:` (conflict), `되돌렸습니다` (reverted), `다시 올렸습니다` (re-uploaded), `다시 받았습니다` (re-downloaded), `남겼습니다` (kept), `건너뛰었습니다` (skipped), `폴더에 접근할 수 없습니다` (cannot access folder) or `실패:` (failed) to the user as they are. The AI never disconnects, cleans up Bitwarden items or deletes folder files on its own
- Never take the sync password, master password or lock PIN in the conversation. They are entered only in the setup window or the unlock screen
- Config file (no secrets): macOS and Linux `~/.config/agent-keyring/config.json`, Windows `%APPDATA%\agent-keyring\config.json`. Names starting with `KS_` are internal to the skill (not listed, synced or injected into commands)

## List
Shows name, username, website and memo separated by tabs. Passwords are not read.
Lock-exempt items (see "Use" below) get `잠금 제외` (lock exempt) in a fifth column (macOS, Linux).
```bash
osascript -l JavaScript $D/kc.js list        # macOS
$PS $D/windows/kc.ps1 list                   # Windows
# Find: task address + purpose words (call once)
osascript -l JavaScript $D/kc.js list --site https://api.github.com/user --query "깃허브 github 토큰" --any   # macOS
$PS $D/windows/kc.ps1 list -Site https://api.github.com/user -Query "깃허브 github 토큰" -Any                # Windows
node $D/linux/keyring.js list --site https://api.github.com/user --query "깃허브 github 토큰" --any          # Linux
```
- When picking an item, look at the filtered list first (to keep information about unrelated items out of the conversation). Look at the full list only when you know neither the address nor the purpose
- **Call the list only once.** Pass the task's target address as is to `--site` (Windows `-Site`) (API URL, git remote, DB connection address, login page).
  Pass the service name and purpose words from the request to `--query` (`-Query`). Add `--any` (`-Any`). If you know only the address, pass only `--site`; if you do not know the address, pass only `--query`
  - `--query` compares English by word and Korean two characters at a time. English words of three or more letters may match by prefix (`jenk` → `jenkins`).
    A Korean transliteration and the English name do not match each other ("깃허브" and `GITHUB`), so put the service name in both Korean and English
  - To filter exactly by characters in the name or memo, use `--match` (`-Match`). Without `--any`, it must match together with the address
- **Output order and grouping**: items whose address matches come first, nearest first (up to 10, `--top N`).
  - An address matches when the host is the same or a subdomain or parent domain. Within that, the order is host match → port match → path match → most purpose words matched.
    The first line is the nearest. If several items share the same host, check the purpose in the memo
  - Items below the line `== 주소가 다른 후보 ==` (candidates with a different address) **have a host different from the task address** (found only by purpose words or `--match`).
    Do not send these items' values to the task address. Use one only after the user confirms: "No item is saved for task address X; there is NAME for another address Y. Use it?"
    This prevents secrets from reaching another domain with a similar name (phishing, another company)
- If no item matches the address (with no `--site`, no item matches the filter), exit code 1. Candidates with a different address are still printed.
  If a login or other task needs that item, do not call the list again; go to "Save on demand" (if there are other candidates, confirm as above first)
- If the item you are looking for is on this PC, do not wait for the automatic pull (it pulls in the background and only adds a `뒤에서 받고 있습니다` (pulling in the background) line). Only when it is missing, wait for the pull and search once more
- If a `[agent-keyring 알림]` line is appended at the end, follow the "Other tasks" section above (on macOS it goes to standard error). It is not an item line
- If the memo's `만료: YYYY-MM-DD` (expires; `Expires: YYYY-MM-DD` in English memos) has passed or is within 7 days, a `[agent-keyring 알림] 만료 지남: NAME` (expired) or `만료 임박: NAME` (expiring soon) line is appended.
  Tell the user after finishing the current task. If the task is about to use an expired item, tell the user before using it, and get the new value by opening the input window with the same title

## Memo
The memo is the field that says how to use the item. Fill it in when saving and read it when using.

**When using**
- The AI picks the item and fields. Once you decide to use the keyring (Priority section above), do not ask the user which item to use; pick it from the name, website and memo in the list and use it right away
- If there are several candidates, tell them apart by memo, and ask only when that still does not decide
- Before use, read the item's memo (list, or macOS `osascript -l JavaScript $D/kc.js get NAME memo`, Windows `$PS $D/windows/kc.ps1 get NAME memo`) and follow it
  - Authentication method (Basic, Bearer, header name, etc.), target environment (dev, qa, prod), allowed operations (read-only, query only, etc.), expiry date
- If the memo's constraints conflict with the request, do not run it and report that (e.g. memo says "read-only" but the request is an UPDATE; the expiry date has passed)
- If you stopped because of a constraint in the memo, quote that sentence in your report

**When saving**
- Build a suggested memo from what the request and conversation tell you. The format follows the reply language
  - Korean: `<용도>. 인증: <방식>. 범위: <권한>. 주의: <제약>. 만료: <YYYY-MM-DD>` (purpose, auth: method, scope: permissions, caution: constraints, expires: date)
    - Example: `GitHub API. 인증: Bearer. 범위: 저장소 읽기/쓰기. 만료: 2027-11-26` (scope: repository read/write)
    - Example: `개발 DB (MySQL). 인증: 사용자/암호. 주의: 읽기 전용, SELECT 만` (dev DB; auth: user/password; caution: read-only, SELECT only)
  - Other languages: the same format as the memo field hint of the English save window, `<Purpose>. Auth: <method>. Scope: <permissions>. Expires: <YYYY-MM-DD>`
    - Example: `GitHub API. Auth: Bearer. Scope: repo read/write. Expires: 2027-11-26`
  - The expiry notice reads both `만료:` and `Expires:`
- Leave out what you do not know, and do not put in guessed values. Windows limits the memo to 256 characters
- If the user says to use the keyring first for that site, add `우선 사용` (use first) at the end of the memo

## Save on demand (no item during a task)
The user does not need to say "키링에 저장해줘" (save to keyring) in advance. If a task needs authentication, the other methods (Priority section) do not work, and the keyring has no matching item, open the save window right away instead of stopping to explain.
- First say so in one line (e.g. "No login info for api.github.com, so opening the save window. Will continue after it is saved")
- Fill in suggested values from the task context
  - Title: the service name (`keyring/GITHUB`, `keyring/DEV_DB`)
  - Website: the `scheme://host` of the current page or API (no path or query). For a DB, like `mysql://host:port/db`; for git, `https://host` of the remote address
  - Username: the login ID visible on screen, in a config file or in a command. Leave empty if unknown
  - Memo: a draft in the Memo section format (purpose, authentication method, target environment)
- **Search and save window in one command.** If a task needs an item, call list and save together from the start. If the item exists, only the list is printed; if not, the window opens right away
  ```bash
  # Windows: opens the window in the same PowerShell process (-Save is the title; -SaveUser, -SaveSite, -SaveMemo are suggested values)
  $PS $D/windows/kc.ps1 list -Site https://api.github.com -Query "깃허브 github" -Any -Save keyring/GITHUB -SaveUser "" -SaveSite https://api.github.com -SaveMemo "GitHub API. 인증: Bearer"
  # macOS, Linux: chained in one Bash call (save window only on exit code 1 = not found)
  osascript -l JavaScript $D/kc.js list --site https://api.github.com --query "깃허브 github" --any || $D/save.sh keyring/GITHUB "" https://api.github.com "GitHub API. 인증: Bearer"
  node $D/linux/keyring.js list --site https://api.github.com --query "깃허브 github" --any || node $D/linux/keyring.js save keyring/GITHUB "" https://api.github.com "GitHub API. 인증: Bearer"
  ```
  - If the output has `== 찾는 항목이 없어 저장 창을 띄움 ==` (item not found, opening save window) (Windows) or a save result (a `제목:` (title) line), the window was opened. It waits until the user enters values, so use timeout 300000
  - If list lines are printed (exit code 0), use the item on the first line without a window
  - If no item matches the address, the save window opens even when candidates are printed below `== 주소가 다른 후보 ==`. If the user cancels the window,
    ask "Use NAME for the other address Y?" only when there were candidates. Never send a candidate's value to the task address without consent
- When saved (exit code 0), continue the task. When cancelled (exit code 1), stop that task and tell the user. Do not open the window again in the same task

If logging in with the keyring value fails (401, the page stays on the login screen, "wrong username or password"), assume the value has changed.
- Say so in one line and open the input window again with the same title (e.g. "Login with the keyring/GITHUB value failed. Opening a window for the new value"). It opens with the existing username, website and memo filled in
- Once saved, retry only once. If it fails again, stop and tell the user
- If it is not a value problem, such as missing permission (403, etc.), network or address errors, do not open the window; report what happened

If the user pasted a secret value into the conversation, treat it as already recorded in the conversation history.
- Do not repeat that value or use it as a command argument
- Open the input window so it goes into the keyring (the user pastes the value into the window again), and recommend issuing a new value (rotating it) at the issuer

## Save
- Never take secret values in the conversation. If the user tries to paste a value, stop them and open the input window
- Get the values through the input window (title, username, password, website, memo). Put the title, username, website and memo you can infer from the request in as suggested values;
  leave unknown ones as empty strings. If the name already exists, empty suggestions are filled with the existing values. The user can edit them in the window.
  It waits until the user enters values, so give a generous timeout (300000)
  ```bash
  $D/save.sh keyring/GITHUB octocat https://api.github.com "GitHub API. 인증: Bearer. 범위: ..."           # macOS
  $PS $D/windows/save.ps1 keyring/GITHUB octocat https://api.github.com "GitHub API. 인증: Bearer. 범위: ..."  # Windows
  ```
- The output is the saved field values and the password length. Cancelling gives exit code 1. Even if the username changes on save, only one item per name remains
- The input window checks a value pasted into the password field only inside the window. The value never reaches the AI
  - It detects the kind from the token prefix (GitHub, GitLab, Slack, Anthropic, OpenAI, Atlassian, npm, PyPI, JWT) and fills an empty website and memo. For PyPI the username is `__token__`
  - If the value looks like a mistake, such as a URL, an email, leading or trailing spaces, the same value as the username, an AWS access key ID or a private key, the window pauses saving once and says so. Pressing save again saves it as is
  - So the website and memo in the save output can differ from the suggested values. Continue based on the values in the output
- The store holds any character. Only line breaks cannot go into the username, website or memo
- The password field in the input window is a single-line field, so pasting a multi-line value (private key, certificate, etc.) may drop the line breaks or keep only the first line, depending on the OS.
  For a multi-line value, guide the user to save it as a single base64 line and write `base64` in the memo. Decode it inside the command when using it (e.g. `printf %s "$KEY_PW" | base64 -d | ssh-add -`).
  If the password length in the save output differs from the original value's length, tell the user
- Bitwarden accepts only about 3,690 bytes of plaintext in the password field (5000 characters after encryption). For a longer password, sync puts the first 3,000 bytes in the password field and the rest in hidden custom fields
  `keyring-pw-2` ..., and appends a note about it to the end of the Bitwarden notes (up to 60,000 bytes). Other PCs join the pieces when pulling. On the phone or web vault, the whole value cannot be copied at once.
  The username is not split (over about 690 bytes, it is not uploaded to Bitwarden, with a `Bitwarden 한도를 넘어 올리지 않았습니다: NAME (...)` (not uploaded, exceeds Bitwarden limit) line; this is not counted as a failure)
- A memo over 256 characters or a website over 256 bytes is not saved on either OS. An empty username or password is not saved either
- When the input window cannot be used (SSH, etc., macOS), give the user a command to run in their terminal. With `-w` last, the value is entered twice without being shown
  ```bash
  security add-generic-password -U -a <username> -s keyring/NAME -l keyring/NAME -G <website> -j "<memo>" -w
  ```
- The new item windows of the Passwords app, Keychain Access or Credential Manager cannot be opened with values filled in by a command. To create an item in the app directly, guide the user to enter it as in the table above.
  An item created in macOS Keychain Access shows a permission prompt once on first read; have the user click "Always Allow"

## Use
Secret values are not in the shell environment in advance. Each time you run a command that needs a value, put **only the items and fields that command needs** into that one command.
The purpose of this skill is for the AI to pick and use usernames and passwords without user intervention. The AI picks items and fields from the list and memos, and never asks the user for values or to choose.
When the command ends, the variables disappear. If the next command needs them, put them in again.

**Steps**
1. Pick the item to use from the list (List section above, one call with the address and name together; bundle the save window if needed). Check the memo's constraints first (Memo section below)
2. Pick only the fields the command needs. Spec format `NAME[:field+field]`; join several items with commas
   | Spec | Variables set | When |
   |---|---|---|
   | `API` | `API_USER`, `API_PW`, `API_URL` (default) | Basic auth etc. that needs username + password + address |
   | `GITHUB:PW` | `GITHUB_PW` only | Bearer auth with a token only. When the address is written in the command |
   | `DB:USER+PW` | `DB_USER`, `DB_PW` | When no address is needed |
   | `API,GITHUB:PW` | Both items | When one command needs both |
   - Fields: `USER`, `PW`, `URL`, `MEMO`. `MEMO` is not in the default (commands do not need it). If `PW` is not chosen, the password is not even read from the store
   - Do not include items or fields that are not needed. There is no way to include all items
3. Run one command in the OS- and tool-specific format below. For a missing item, a name that breaks the rules or an unknown field, the command is not run and it ends with exit code 44.
   If it was because the item is missing, follow "Save on demand" above.
   On macOS, exit code 6 means the keyring is locked with Touch ID and the unlock was not granted (standard error `키링이 잠겨 있습니다. Touch ID 로 잠금 해제를 승인한 뒤 다시 시도하십시오.` (the keyring is locked; approve the unlock with Touch ID, then try again); on an English OS `The keyring is locked. Approve the unlock with Touch ID, then try again.`. Causes: the Touch ID window was cancelled, no response for 60 seconds, or a session that cannot show the window, such as SSH).
   It is also 6 when the lock is not in use but a temporary lock (use block) is on (standard error `키링이 임시 잠금(사용 차단) 상태입니다. Touch ID 로 승인한 뒤 다시 시도하십시오.` (the keyring is on hold; approve with Touch ID, then try again)). Handle it the same way. If phone approval is registered for the temporary lock, the next line is `To release with phone approval: lock.sh unlock --phone`, and `lock.sh unlock --phone` releases it as in the phone unlock below.
   Tell the user in one line, ask them to approve Touch ID, then run the same command once more (the window appears again). If they cancelled or it ends with 6 again, stop and tell them.
   `$D/lock.sh status | lock | unlock` check the state, lock now, and open the unlock window. When the user says "키링 잠가줘" (lock the keyring), run `lock` and relay its output line as is.
   When the lock is not in use, `lock` sets a temporary lock (use block). It does not encrypt values; it only stops keyring commands from taking values out, and cannot stop direct reads of the Keychain. Tell the user this, and that turning on [잠금 사용] (Use lock) on the setup window's Lock tab encrypts the values too (if the user wants, `KS_SETUP_TAB=lock osascript -l JavaScript $D/bw.js setup`, timeout 300000). The AI does not delete the temporary-lock marker file (`hold.json` in the settings folder). `unlock` both unlocks and releases the temporary lock.
   Do not run `unlock` unless the user asked for it. If a Touch ID window the user did not ask for appears, tell them not to approve it and to cancel.
   If the user is away from the Mac and asks to "unlock with the phone", pass the approval link from `$D/lock.sh unlock --phone` to the conversation as is and wait for the result with `$D/lock.sh phone wait` (timeout 330000 or more). Do not run `phone wait` in the foreground in the response that passes the link. A user reading the conversation remotely or on the phone receives the message only when the response ends, so waiting in the same response lets the approval time run out while the link is still unseen. If the tool can run commands in the background (Claude Code `run_in_background`, etc.), run `phone wait` in the background, end the response and continue from the completion notice; otherwise end the response and run `phone wait` when the user says they approved. On 0, run the original command again; on 6, stop and tell the user. If phone approval is registered, the line `To unlock with phone approval: lock.sh unlock --phone` follows the standard error of 6.
   For "폰 승인 등록해줘" (register phone approval), run `$D/lock.sh phone add` (timeout 600000. Touch ID approval at the Mac, then the registration window. Exit code 1 in an SSH session. If the lock is not in use, it registers for the temporary lock). For "폰 승인 지워줘" (remove phone approval), run `$D/lock.sh phone remove`.
   If the user asks to change the lock times (e.g. "키링 잠금 6시간으로 늘려줘" (extend the keyring lock to 6 hours)), run `$D/lock.sh settings --phone --idle <time>` or `--max <time>` (time: `1d2h30m` · `6h` · `45m` · `0` = off) with only the values the user stated; when it is unclear whether they mean the time after last use (`--idle`) or the max hold (`--max`), ask first. The phone page shows the change and the user approves it with the fingerprint. Pass the link and wait exactly as for the phone unlock above. Without phone approval registered, guide them to the setup window's Lock tab at the Mac.
   On macOS, exit code 1 with `이 Mac 에서 잠금 키를 쓸 수 없습니다` (on an English OS `The lock key cannot be used on this Mac`) means lock settings moved from another Mac. Do not run it again; pass the message (setup window [Reset keyring]) on as is.
   Turning the lock on or off (the [잠금 사용] (Use lock) toggle on the Lock tab) or resetting it is done by the user in the setup window. Details are in `references/macos-lock.md`.
   On Linux, exit code 6 means the keyring is locked with a PIN (standard error `키링이 잠겨 있습니다. keyring.js unlock 으로 PIN 을 입력하십시오.` (the keyring is locked; enter the PIN with keyring.js unlock). Sync gives a `실패:` line containing the same message and exit code 6).
   A command the AI runs is not in a terminal, so it ends with 6 without an unlock screen. `save` and `import apply` also end with 6 before opening the save window or reading the source.
   Tell the user in one line and open the PIN screen with `node $D/linux/keyring.js unlock` (timeout 300000). Once unlocked (exit code 0), run the same command once more.
   On a device with phone approval registered, when run over SSH or with nowhere to show the PIN screen, `unlock` prints a phone approval link and exits (exit code 0). Pass that link to the conversation as is and wait for the result with `node $D/linux/keyring.js phone wait` (timeout 330000 or more; wait the same way as on macOS above); on 0, run the same command again; on 6, stop and tell the user. On Linux reached over SSH, `unlock --phone` may be used from the start. If phone approval is registered, the line `To unlock with phone approval: keyring.js unlock --phone` is added to the standard error of 6.
   For "폰 승인 등록해줘" (register phone approval), run `node $D/linux/keyring.js phone add` to show the PIN screen and then the registration screen (timeout 600000. Show it in a terminal window like setup; with nowhere to show it, or for an SSH command without a terminal, it ends with exit code 1, so ask the user to run it in a terminal on the device or with `ssh -t`). Exit code 3 means it is already registered. Pass the message on as is, and if the user wants to register again, run `phone add --replace`. For "폰 승인 지워줘" (remove phone approval), run `phone remove`.
   If the user cancelled or it gives 6 again, stop and tell the user. If an unlock screen appears that the user did not ask for, tell them to cancel it
   On Linux, when the user says "키링 잠가줘" (lock the keyring), run `node $D/linux/keyring.js lock`. If the lock is not in use it ends with `잠금을 쓰지 않습니다` (lock not in use) (Linux has no temporary lock). Relay that line and tell the user that to lock, they turn on [잠금 사용] (Use lock) on the setup screen's Lock tab and set a PIN
   If the user says they forgot the PIN, open the setup screen (`keyring.js setup`). If phone approval is registered, point them to the way to clear the current PIN on the Lock tab, enter a new PIN and save (confirmed by phone approval, items kept); otherwise point them to [Forgot PIN] ("PIN lock" in `references/linux.md`). The AI does not reset it
   On Windows, exit code 6 means the keyring is locked and approval was not given (standard error such as `키링이 잠겨 있습니다. kc.ps1 unlock 으로 승인한 뒤 다시 시도하십시오.`, the keyring is locked; approve with kc.ps1 unlock, then try again). Commands that need values show the approval window (Windows Hello or keyring PIN) themselves.
   Tell the user in one line, ask for approval, and run the same command once more. If it is 6 again, stop and report. Commands that came in over SSH end with 6 without a window; with the keyring PIN, the user runs `kc.ps1 unlock` in a terminal on that PC.
   If phone approval is registered, the line `폰 승인으로 열려면: kc.ps1 unlock -Phone` (to unlock with phone approval) follows the standard error of 6. If the user is away from the PC and asks to "unlock with the phone", pass the link from `$PS $D/windows/kc.ps1 unlock -Phone` to the conversation as is and wait for the result with `kc.ps1 phone wait` (timeout 330000 or more; wait the same way as on macOS above). It works the same for the lock and the temporary lock. On 0, run the original command again; on 6, stop and tell the user.
   For "폰 승인 등록해줘" (register phone approval), run `$PS $D/windows/kc.ps1 phone add` (timeout 600000. Approval at the PC, then the registration window. Exit code 1 over SSH and similar). Exit code 3 means it is already registered. Pass the message on as is, and if the user wants to register again, run `phone add -Replace`. For "폰 승인 지워줘" (remove phone approval), run `phone remove`.
   For "키링 잠가줘" (lock the keyring), run `$PS $D/windows/kc.ps1 lock` (if the lock is not in use, it sets the temporary lock as on macOS); `lock-status` shows the state. The user turns the lock on or off and resets it on the Lock tab of the setup window (`references/windows-lock.md`)
   Lock-exempt items: items the user picked under `잠금 제외` (Lock exempt) [선택...] (Choose...) on the setup Lock tab are used without approval (Touch ID, Windows Hello, PIN) even while locked. Their values are stored unencrypted, and the designation stays on this device (not synced).
   When an unattended job such as a batch or cron job ends with 6 because of the lock, point the user to this. The user picks the items in the window (saving needs approval); the AI does not.
   If one command mixes in an item that is not lock-exempt, it is still 6 while locked

**Format by OS and tool**
- macOS (Bash tool): wrap with `with-keyring.sh`. Wrap `sh -c '...'` in single quotes so the outer shell does not expand it first
  ```bash
  $D/with-keyring.sh API sh -c 'curl -s -u "$API_USER:$API_PW" "$API_URL/v1/me"'
  $D/with-keyring.sh GITHUB:PW sh -c 'curl -s -H "Authorization: Bearer $GITHUB_PW" https://api.github.com/user'
  ```
- Windows Git Bash (Bash tool): inside a subshell `( ... )`, take the export lines only through eval and run the command in the same subshell. Do not send the output to the screen or a file.
  The variables disappear when the subshell ends. Chain with `&&` so the command does not run if an item is missing
  (Windows PowerShell 5.1 breaks double quotes in external command arguments, so do not pass `sh -c '..."..."'` to with-keyring.ps1)
  ```bash
  ( e=$($PS $D/windows/export-env.ps1 API) && eval "$e" && unset e && curl -s -u "$API_USER:$API_PW" "$API_URL/v1/me" )
  ```
- Windows PowerShell tool: load `kc.ps1` and use the values only inside the script block of `Invoke-WithKeyring`. When the block ends (even on error), the variables are restored.
  If the execution policy blocks it, put `Set-ExecutionPolicy -Scope Process Bypass -Force` first (applies to this process only)
  ```powershell
  . "$D\windows\kc.ps1"
  Invoke-WithKeyring API {
      $auth = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$($env:API_USER):$($env:API_PW)"))
      Invoke-RestMethod "$env:API_URL/v1/me" -Headers @{ Authorization = "Basic $auth" }
  }
  ```
- Windows cmd, PowerShell 7 and other shells: `$PS $D/windows/with-keyring.ps1 API <command> [args...]`

**Where values go (terminal, browser, app)**
Principle: the AI decides only which item goes where; the value is actually entered by a single automation program (command, script) wrapped in the format above.
The automation program may call an existing tool, or the AI may write a new one for the task. Either way, it receives values only through environment variables (`$<NAME>_PW`, etc.).
The AI never writes values directly as tool call arguments or characters to type (they would stay in the conversation).
- Terminal: DB clients, curl, git, etc. If the tool supports it, pass the password through an environment variable or standard input instead of a command argument (arguments can be visible in the process list)
  ```bash
  $D/with-keyring.sh DEV_DB:USER+PW sh -c 'MYSQL_PWD="$DEV_DB_PW" mysql -h db.dev.example.com -u "$DEV_DB_USER" -e "SELECT 1"'
  $D/with-keyring.sh DEV_PG:USER+PW sh -c 'PGPASSWORD="$DEV_PG_PW" psql -h pg.dev.example.com -U "$DEV_PG_USER" -c "select 1"'
  ```
  - When there is no client and you run it in a container (docker run), still pass values as environment variables. With only the name, as in `-e VAR`, docker copies the value from its own environment into the container (the value does not stay in command arguments or files)
    ```bash
    $D/with-keyring.sh DEV_DB:USER+PW sh -c 'MYSQL_PWD="$DEV_DB_PW" docker run --rm -i -e MYSQL_PWD mariadb:11 mariadb -h db.dev.example.com -u "$DEV_DB_USER" -e "SELECT 1"'
    ```
  - Do not read the store directly (`security find-generic-password -w`, `secret-tool lookup`). With the lock on this returns ciphertext (`ks1:`) and the login fails. Use `with-keyring.sh` in scripts and settings you write too
  - To let git (https) log in with a keyring item, do not write your own helper that reads the value; connect it with `$D/git.sh connect NAME` (macOS, Linux; run inside the repository, or `--global` for all repositories). After that, run `git push` as usual. If the keyring is locked, macOS shows the Touch ID window, and git stops with the reason if it is not approved
    - This changes git settings, so run it only when the user asked for it or agreed. `git.sh get` prints the value, so do not run it directly
    - After the lock is turned on, or when `git push` fails with `Invalid username or token` or similar, find settings that read the store directly with `$D/git.sh check` and report them. Disconnect with `$D/git.sh disconnect NAME`
  - Do not write values to config files (my.cnf, .pgpass, etc.). If the password contains `#`, `"`, `\` or `:`, an unquoted value is cut off as a comment or escape and the login fails.
    If the tool accepts only a file, create a temporary file with mode 600 inside that command, delete it at the end, and follow the format's quoting rules
    - MySQL and MariaDB option files: wrap the value in double quotes, and replace `\` with `\\` and `"` with `\"` (`password="..."`)
    - PostgreSQL `.pgpass`: replace `\` with `\\` and `:` with `\:`
- Browser: first use the browser's Bitwarden extension autofill (Priority above). If that still does not work, fill the username and password fields with the input commands of a browser automation tool (Playwright, CDP, etc.) or an automation script written by the AI, wrapped in the format above
  - A script runner that does not inherit shell environment variables cannot be wrapped in the format above. In that case, run the keyring lookup command as a child process inside the script, receive the value only into a variable, and fill the input field without printing, returning or writing it to a file. Do not write values into the script
- App: wrap the app's login command, or an automation script written by the AI (AppleScript and System Events, PowerShell UI Automation and SendKeys, etc.), in the format above
- Rules for both browser and app
  - Right before input, the program checks the target: for a browser, that the current page's host equals the host of the item's website (`<NAME>_URL`);
    for keystroke input, that the frontmost window (process, window title) is the intended app or site. If not, it does not enter anything and stops (prevents phishing and passwords going into another window)
  - Write only environment variable names in automation script files, never values. The script does not print or record values and outputs only the result (success, failure)
  - After input, check only whether the login succeeded. Do not read back the password field's value, and do not capture a screen where the password is not masked
  - When a two-factor authentication screen appears, hand the authentication (phone approval, code entry) to the user. If that screen has an option such as "don't ask again on this browser", "register as a frequently used device" or "trust this device", turn it on before handing over.
    This lets later logins on this browser pass with only username and password, without two-factor authentication. Tell the user in one line that you turned it on
  - Some sites send the phone notification right after login, so if the user approves first there is no chance to turn on the option. In the same step that clicks the login button (same command or script), wait for either login completion or the two-factor screen, and if it is the two-factor screen, turn on the option immediately and then hand over

**Rules**
- Send values only to the host of the item's website (`<NAME>_URL`). If the website is empty, use the value only when its purpose is clear from the memo or request
- Do not echo or print variables. Only reference them inside the command. Do not run commands that print all environment variables, such as `env`, `set` or `printenv`, in the same scope
- Do not write export lines or values to shell config files or script files

## Copy to clipboard
When the user wants to paste a value themselves and asks, for example, "copy the Naver password" or "put the GITHUB token on the clipboard", put the value on the clipboard.
The value goes straight from the store to the clipboard and never enters the AI's conversation or output.
```bash
$D/copy.sh NAVER                                # macOS (password)
$D/copy.sh NAVER:USER                           # macOS (user name)
node $D/linux/keyring.js copy NAVER             # Linux · Termux
$PS $D/windows/kc.ps1 copy NAVER                # Windows
```
- Run it only when the user asks to copy. Do not use it for login automation (Use section above)
- If the user asks to "show" or "tell" a value, do not write it in the conversation; copy it with this command and say it is on the clipboard
- The AI picks the item from the filtered list as in the List section. The only fields are the password (`PW`, default) and the user name (`:USER`)
- The clipboard is cleared after 30 seconds. If something else was copied in the meantime, it is left alone.
  Change the time with `--clear SECONDS` (Windows `-Clear SECONDS`, 0-600, 0 = never clear) only when the user names a time
- The AI never reads the clipboard (`pbpaste`, `Get-Clipboard`, `termux-clipboard-get`, `wl-paste`, `xclip -o` and the like). Judge the result only by the exit code and the result line
- Relay the result line (`keyring/NAVER 의 암호를 클립보드에 복사했습니다. 30초 뒤 지웁니다.`, "Copied the password of keyring/NAVER to the clipboard. It will be cleared in 30 seconds.") and tell the user to paste within that time
- Exit codes
  - 0: copied
  - 6: locked. Handle it as in the lock steps of the Use section. Lock-exempt items are copied even while locked
  - 44: missing item, invalid name or unknown field. 2: usage error
  - 1: any other failure. Relay standard error as is
- A command that came in over SSH does not copy (exit code 1). The clipboard belongs to the device that ran the command, so a remote user cannot paste from it
- Linux needs a clipboard tool: on Termux the `termux-api` package and the Termux:API app; on desktops Wayland `wl-clipboard` or X11 `xclip` · `xsel`.
  If none is present, relay the install hint from standard error. The AI does not install it
- While the value is on the clipboard, other apps can read it too. Per-platform protection:
  - macOS: kept on this Mac only (not handed to Universal Clipboard). Marked with `org.nspasteboard.ConcealedType` so clipboard history apps do not store it (only apps that honor the marker)
  - Windows: marked to stay out of clipboard history (Win+V), cloud clipboard and clipboard monitor apps
  - Android (Termux): it may stay in the keyboard app's clipboard history (Samsung Keyboard, Gboard), and Android 13 and later briefly show a copy preview (not checked on a device)

## Rename
Changes only the name and keeps the other fields. If the new name exists, it stops, and it deletes the old item only after confirming the new item was saved.
If the user did not choose a new name, ask in the conversation. When done, also update the places that used that name (memory, commands in other skills).
Renaming a lock-exempt item leaves the new name not exempt (it is encrypted when the lock is in use). Tell the user, and if the batch job still needs it, tell them to pick the new name again on the setup Lock tab.
```bash
$D/rename.sh GITHUB GITHUB_WORK                 # macOS
$PS $D/windows/kc.ps1 rename GITHUB GITHUB_WORK # Windows
```

## Edit fields
Changes only the given fields among username, website and memo. It opens no input window and keeps the password (read only inside the script and written back with the same value).
```bash
$D/edit.sh GITHUB --memo "GitHub API. 인증: Bearer. 만료: 2027-06-30"           # macOS
$PS $D/windows/kc.ps1 edit GITHUB -EditMemo "GitHub API. 인증: Bearer. 만료: 2027-06-30"   # Windows
```
- Fields: `--user`, `--site`, `--memo` (Windows `-EditUser`, `-EditSite`, `-EditMemo`). Several fields can be given at once
- An empty string clears that field. The username cannot be cleared
- The output is the changed fields, the saved field values and the password length. If nothing changed, `바뀐 칸 없음` (no fields changed); if the item does not exist, exit code 44
- The memo format and limits from the Memo section (memo 256 characters, website 256 bytes) are the same as for saving
- Only to change the password (value), open the save input window with the same title

## Delete
Show the list line of the item to delete and run it after the user confirms.
```bash
$D/delete.sh NAME                               # macOS
$PS $D/windows/kc.ps1 delete NAME               # Windows
```
If Bitwarden or a sync folder is connected, save, edit fields, rename and delete finish the sync too (Bitwarden upload, this PC's folder file update), and list and `with-keyring` first pull other PCs' changes (timeout 180000 or more).
A deleted item moves to the Bitwarden trash (it can be restored in the Bitwarden app within 30 days). Through the sync folder, an item missing from this PC's file is also deleted on PCs that pull that file (unless that PC changed it). Report the results below `== 자동 동기화 ==` (automatic sync) and `== 자동 받기 ==` (automatic pull) as described in `references/sync.md`.
