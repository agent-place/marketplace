# agent-keyring on Windows

[한국어](windows.md) | **English**

[Back to README](../README.en.md)

On Windows, secret values are stored in Credential Manager. The save window and the setup window have the same layout as on macOS, and no additional tools are needed.

## Unsupported features

- Lock: a Windows Hello lock is planned for a later stage and is not included in this version
  - The temporary lock, lock-exempt items and phone fingerprint approval are not supported either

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
- A `sync.lock` left by a sync that was forced to end is not reclaimed automatically
- Folder sync files are written to a temporary file and then swapped in
  - On some USB and network file systems that do not support the swap, the file is overwritten instead, which is not atomic
- Sync time has not been measured
