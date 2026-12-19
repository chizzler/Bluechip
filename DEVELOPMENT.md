# Developing Bluechip

Technical notes for working on Bluechip. For installing and using it, see
[README.md](README.md). For philosophy, performance findings and future ideas,
see [PROJECT.md](PROJECT.md).

## Slot replacement

Bluechip started from `omarchy plugin clone omarchy.bluetooth` and keeps
`"omarchy": { "clonedFrom": "omarchy.bluetooth" }` in `manifest.json` alongside
the stock `moduleName` / `ipcTarget` (`omarchy.bluetooth`) in `Panel.qml`. With
both in place:

- `omarchy plugin add … --enable` puts Bluechip in the stock widget's spot in
  the bar without disturbing the rest of the bar layout.
- Shell calls targeting `omarchy.bluetooth`—including the default
  `Super+Ctrl+B` (`omarchy-shell shell toggle omarchy.bluetooth`)—route to
  Bluechip through `PluginRegistry.resolveEnabledId`, and direct IPC calls hit
  its `ShellIpc` handler over Omarchy's in-process socket.

Upstream original, for comparison:
`/usr/share/omarchy/shell/plugins/panels/bluetooth/`.

## Files

| File | Role |
|------|------|
| `manifest.json` | Plugin manifest (ID `io.github.chizzler.bluechip`) |
| `Panel.qml` | Bar button, lazy popup, in-place list models, details card, rename, switches and gauge |
| `Model.js` | Pure helpers: labels, uniform row schema, battery gauge model, device type names and glyphs |
| `bt-details` | Bash + jq helper. Prints extra per-device details as JSON |

## Architecture

- **`bt-details <mac>…`** prints JSON keyed by lowercase MAC in three processes
  total (`bash`, one `busctl`, one `jq`), regardless of device count.
  - `profiles` and `hardwareId`: read from BlueZ `Device1` (`UUIDs`,
    `Modalias`) via a single `ObjectManager.GetManagedObjects` call. Common SIG
    UUIDs map to names; others show as `0x…`.
  - `battery`: `{source, percent, level, status}` from the
    `/sys/class/power_supply` entry whose HID parent's `uevent` has
    `HID_UNIQ=<mac>`, falling back to a MAC in the supply's directory name
    (hid-sony, hid-playstation, hid-nintendo) when `HID_UNIQ` is missing or a
    USB serial. `-`/`_` separators normalise to `:`. Batteries reported by
    BlueZ itself already arrive via Quickshell's `device.battery`, so the
    helper doesn't duplicate them.
- **Detail refreshes (`Panel.qml`):** runs `bt-details` on open, every 10 s
  while open, and when `connectedKey` changes—covering connected devices plus
  `expandedAddress`. Same-turn requests coalesce via `Qt.callLater`, overlapping
  runs queue one follow-up via `detailsDirty`, and identical JSON (`extrasText`)
  is ignored so bindings don't re-evaluate unnecessarily.
- **Lazy popup & idle state:** `KeyboardPanel` builds its `content` component
  on first open rather than on every monitor at startup. `DeviceDetails` and
  `ConfirmDialog` each sit behind a `Loader` so neither exists while closed.
  While closed with no action in flight (`!opened && !hasPendingActions`),
  `deviceGroups` sleeps and `icon` uses `Model.hasConnectedDevice`.
- **Rename editor lifetime:** its own `Loader` creates the editable field only
  while the panel is open and that device is being renamed. Opening Details
  creates no text input; save, cancel, or close destroys it. Visibility alone
  is insufficient: on affected Qt builds, even a hidden editable TextField
  reads clipboard text on clipboard changes to update `canPaste`. This avoids
  that automatic transfer outside an explicit rename; it does not repair Qt's
  clipboard reader while the editor is open.
- **In-place list models:** `connectedModel` (`Repeater`) and `scrollModel`
  (`ListView`) are `ListModel`s synced in place (`syncRowModel`) over a fixed
  primitive schema (`Model.rowKeys`). Scan updates only insert, move, remove or
  update changed rows, preserving open cards and active edits in `renameField`.
  Models stay frozen on close so the fade-out doesn't flash empty.
- **Device properties & labels:** rename, Trusted and Blocked write `name`,
  `trusted` and `blocked` directly on Quickshell's `BluetoothDevice` (BlueZ
  `Device1`). An empty name clears the alias. `Model.deviceLabel` prefers the
  alias unless it looks like a MAC or UUID, falling back to `deviceName`.
- **Battery gauge:** `Model.batteryLevel` resolves BlueZ percentage or driver
  percentage/coarse `capacity_level` into 0–5 segments (`Commons.Color.accent`,
  or `Commons.Color.urgent` at ≤20% / Low / Critical) and pairs it with the
  driver's `status` (`Charging`, `Full` → `Charged`, `Not charging`).
- **Device actions:** connect, pair, disconnect and forget run
  `omarchy-bluetooth <action> -- <mac>`, like the stock widget. The power
  switch runs `omarchy-bluetooth on|off`, which moves the rfkill soft block
  via `omarchy-bluetooth-power`. Don't use `omarchy-bluetooth-device`: it
  swallows every error, and Omarchy 4.6 no longer calls it.
- **Connect feedback:** `omarchy-bluetooth connect`/`pair` exit 0 only once
  BlueZ reports the device connected, and exit 1 on any failure. Connect and
  pair run it via a per-attempt `Process` (`sh -c 'setsid "$@" & wait $!'`) so
  `setsid` protects in-flight pairings across shell restarts while `wait`
  passes on the exit code.
  - Non-zero exit: unless the device is connected anyway, the row shows
    `"Couldn't pair"` or `"Couldn't connect"` for 6 s, timed by the
    `Process`'s `expiry` timer.
  - Zero exit: the `Process` goes at once. `syncPendingActions` clears
    `"connecting"` and switches audio when BlueZ reports `Connected`. If the
    device dropped straight away, `pendingTimeout` clears the mark within
    20 s, with no failure message.
  - Duplicate clicks while an attempt is running are ignored, and
    `pendingTimeout` (20 s) spares entries whose helper is still running (since
    pairing can take over 40 s).
- **Forget confirmation:** `requestForget` sets `forgetTarget`, activating the
  `ConfirmDialog` loader, growing the panel to at least `Style.space(170)`,
  blocking `PanelKeyCatcher`, and handing focus to `forgetKeys`.

## Workflow and gotchas

- **Restart after edits.** Hot reload logs "Local plugin changed" but keeps
  serving the cached component; run `omarchy restart shell`.
- **Symlinked checkouts work.** The plugin scanner globs `"$dir"/*/`, so
  `~/.config/omarchy/plugins/io.github.chizzler.bluechip` can symlink here.
- **`console.log` doesn't reach `quickshell log`.** To inspect live state, add
  a temporary function on `ShellIpc` returning a string and call
  `omarchy-shell omarchy.bluetooth <function>`.
- **Keyboard grab during `wtype` tests.** `x` then `Enter` forgets the selected
  device; always close the panel in the same `wtype` command.
- **Screenshots:** the panel opens on the focused monitor—capture that output.
- **QML `visible` trap:** a child's `visible` reads `false` while its parent is
  hidden. Never bind a container's `visible` to its children's `visible`.

## Regression checks

Run `python3 tests/rename_clipboard.py` with PySide6 installed. It runs the
production name/rename rows offscreen with native Qt text input and isolated
presentation stubs. A harmless counted clipboard offer checks that Details,
save, cancel, and panel close leave no editor or clipboard-body reads. It also
checks focus, selection, Enter, Escape, the Save button, and an empty alias.
An optional path to an older `Panel.qml` demonstrates the original failure.

## Keeping up with upstream

After Omarchy updates, diff `/usr/share/omarchy/shell/plugins/panels/bluetooth/`
(`Panel.qml` and `Model.js`) against Bluechip and port relevant changes. Synced
with Omarchy 4.6.0 (`Commons.Color`, `ShellIpc`, lazy `KeyboardPanel` content,
`Commons.I18n` strings, `Style.duration` timings, `Style.heroTitleInset`, and
the `omarchy-bluetooth` command-line tool).

Strings Bluechip shares with upstream use upstream's `bluetooth.*` keys in
`/usr/share/omarchy/default/i18n/<code>/shell.json`, so they follow the shell
language. Bluechip's own strings (details card, rename, switches, battery
states) stay English for now. To translate them, ship `i18n/en.json` (plus
other languages) and read it through `Commons.Translations { directory:
Qt.resolvedUrl("i18n") }`, which follows the same language setting.
Wrap every animation duration in `Style.duration(ms)`, so `omarchy toggle
animations` turns it off.
