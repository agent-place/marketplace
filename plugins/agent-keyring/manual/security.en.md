# agent-keyring Security and Limitations

[한국어](security.md) | **English**

[Back to README](../README.en.md)

## Security

- Host restriction (values are sent only to the website's host) and not printing values are instructions in the skill and are not technically enforced
  - Limiting delivery to a single command and the selected fields reduces the impact
- The OS store is unlocked when the user logs in
  - While it is unlocked, programs running with the same user's privileges can read items
- Values passed to a command can be read by that command and its child processes
  - The user must give tokens only the minimum permissions needed
- Bitwarden sync logs in with a personal API key, so it bypasses Bitwarden's two-step login
  - The user key that decrypts the vault is kept in the OS store
  - The OS store of a PC with the keyring installed therefore becomes a means of access to the whole Bitwarden vault
- If a PC is lost, the user must rotate the API key in the Bitwarden web vault and, if needed, rotate the account encryption key
- Updates download the latest version from GitHub without signature verification
- Backup files created when importing from plaintext files keep the original values in plaintext ([Importing from plaintext files](usage.en.md#importing-from-plaintext-files))
- Anyone who has both a sync folder file and the sync password can read every item in the file
  - The user must choose a sync password not used anywhere else, and carry files only through locations that only the user can access
- A PC connected to a sync folder keeps the folder key in the OS store
  - That PC's OS store therefore becomes a means of access to all folder files
- The Linux encrypted file store keeps its encryption key file in the same user folder
  - Programs running with the same user's privileges can read items; only store files copied without the key file are protected
- On Linux, with the PIN lock set up, copying the store together with the key file while locked yields only encrypted values
  - Its effect and limits are described in the [Linux guide](linux.en.md#protection-and-limits)
- A value copied to the clipboard can be read by other apps of the same user until it is cleared
  - macOS keeps it on this Mac only (not Universal Clipboard) and adds the exclusion marker for clipboard history apps (`org.nspasteboard.ConcealedType`)
  - Windows keeps it out of clipboard history (Win+V) and cloud clipboard
  - On Android it may stay in the keyboard app's clipboard history (Samsung Keyboard, Gboard) (not checked on a device)
- On macOS, with the Touch ID lock set up, copying keychain items while locked yields only encrypted values
  - Its effect and limits are described in the [macOS guide](macos.en.md#protection-and-limits)
- On Windows, with the lock set up, copying Credential Manager items while locked yields only encrypted values
  - Its effect and limits are described in the [Windows guide](windows.en.md#protection-and-limits)

## Limitations

- Username, Website and Notes cannot contain line breaks
- Sync works per item
  - If different fields of the same item are edited on both sides, the whole item from the more recently edited side is kept
- Conflicts are resolved by original modification time
  - Limits of conflict resolution, such as PC clock differences, are described in [Known limitations and performance](sync.en.md#known-limitations-and-performance)
- Bitwarden sync handles only items in the personal vault
  - Organization items are not synced
