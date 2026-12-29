# Ulixes guide

[Home](../README.md) · [简体中文](./guide.zh-CN.md)

## Public Beta

Back up your vault and try the beta on a copy first. Requires Obsidian 1.15.1 or later.

- In **Settings → Community plugins → Browse**, find Ulixes and select **Install**, then **Enable**.
- In BRAT, add https://github.com/designservice/ulixes and select the latest release.
- To install manually, download `main.js`, `manifest.json` and `styles.css` from the [release](https://github.com/designservice/ulixes/releases/latest). Place them in `.obsidian/plugins/ulixes/` inside the vault and enable Ulixes in Community plugins.
- Use the same version on each device. Cross-device history is optional. Sync timing depends on your provider. [Report issues](https://github.com/designservice/ulixes/issues) with synthetic examples only. Reports are public.

### Touch ID for Mac

Install and enable [Ulixes Touch ID](https://community.obsidian.md/plugins/ulixes-touch-id) in Community plugins. Then turn on Touch ID in **Settings → Ulixes → Privacy Lock**.

For manual installation, follow these steps.

1. [Download Ulixes Touch ID 1.3.1](https://github.com/designservice/ulixes-touch-id/releases/download/1.3.1/Ulixes-Touch-ID-1.3.1.zip) and unzip it.
2. Open your vault in Finder. Press ⌘⇧. to show hidden files. Place the whole `ulixes-touch-id` folder in `.obsidian/plugins/`. If you use a custom config folder, use its plugins directory.
3. In **Settings → Community plugins**, refresh the list and enable Ulixes Touch ID. Open **Settings → Ulixes → Privacy Lock** and turn on Touch ID.

## First use

In the same vault on each device, check that Ulixes is enabled in Obsidian Settings → Community plugins. On an empty workspace the library opens on first use. When another note is open, choose Open Ulixes or run Open writing library.

For the intended layout, choose **Default** in Obsidian **Settings → Appearance → Themes**. On iPhone, turn off **Native interface** in **Settings → Interface** first. Ulixes highlights the controls if you need to change them. You can still choose an editor theme in **Ulixes → Writing**.

Enable Cross-Device Sync in Ulixes → Version History separately on each device. The vault sync provider must also transfer the history files.

The Properties panel is hidden by default on Ulixes sheets. Run Toggle sheet properties to reveal it. Compare shows differences between the selected version and the current sheet.

## Password lock
In Settings → Ulixes → Privacy Lock, set a password separately on each device. Use at least eight characters. A salted verifier is saved in local vault storage. The password does not sync. The lock covers the interface on startup, after the configured time away on desktop (five minutes by default) or when hidden on mobile. You can also run **Lock library**. Changing or removing a password requires the current password.

You can add a hint when you set or change your password. Changing the password replaces your old hint. Leave the new hint blank to remove it. The hint is stored as plain text on this device. Anyone can select the **?** button after one incorrect password. Never include the password or private details.

Touch ID is an optional Mac add-on. You can use Touch ID without a library password. macOS handles authentication, including the Mac login password when offered. Any fingerprint accepted for this account can unlock the interface. If you already use both options, turning off the library password requires that password and successful Mac verification. Changing a library password requires enabling Touch ID again.

With Mac-only unlock, keep the extension installed. If disabled, select **Restore Touch ID** on the lock screen, then verify with macOS. If missing, reinstall the extension and restart Obsidian. Turn off Touch ID before removing the extension or downgrading Ulixes.

This is a privacy screen. Other apps can read your files. It cannot cover the time before plugin load or prevent access through restricted mode. If you forget the password, disable the plugin in restricted mode to access the vault. Keep backups and use the system lock.

## Getting started

1. Back up your vault. To try a local build, use an empty test vault. Copy the three files listed under **Build** to the plugin folder named `ulixes` inside your vault configuration directory. Enable Ulixes under **Community plugins**.
2. Choose the book icon or run **Ulixes: Open writing library**. On phones the library opens at startup. Ulixes adds a library, a sheet list and an inspector and adjusts the workspace layout while active.
3. Use **New group** in Notes for loose sheets, or **New project** for a longer work. Write in Obsidian's Markdown editor. Canvas and Bases use their native views and require the corresponding core plugins.
4. On desktop, assign your preferred shortcut to **Quick Open** in **Settings → Hotkeys**. No default key is claimed.

## Files and recovery

- Choose separate Notes and Projects folders. Ulixes refuses overlapping paths, a conflicting Trash location or a nonempty new Trash folder. If another device changes settings, let sync finish and restart Obsidian before making further edits. Simultaneous offline changes can still conflict.
- After an upgrade or a device change, Ulixes may ask you to check the Trash location or the file path. Check the path and back up anything you want to keep before continuing. Emptying Trash includes files hidden from the list. If Ulixes cannot verify the files, it stops deletion. Emptying Trash or a folder under Other Folders processes only confirmed files one at a time. Folders remain in place to protect late arrivals. Empty Trash affects only the current library or project. You cannot restore removed items in Ulixes. Obsidian handles deletion. Ulixes warns you before permanent deletion and stops if the deletion method is unknown or changes.
- Enabling the plugin creates missing library folders. The defaults are `Ulixes/Projects`, `Ulixes/Notes`, its `Inbox`, and `Ulixes/Trash`. Existing files inside these locations can appear in the library. From 1.6.2, Other Folders shows ordinary folders at the vault root as well as those beside Notes. In 1.6.0 only folders beside Notes are shown. To include a folder in All, use its menu. Document import copies loose sheets to Imports by default and preserves folder hierarchies. Additional library ZIPs can be added in backup preview. Overlapping source IDs require separate imports.
- Sheets remain Markdown. Some actions add properties for identity, order, goals, favorites, notes, links or import provenance. New sheets can take their names from the text. Following imported titles is optional. Group and sheet moves can change paths. Project data can include `_project.md`, `Extras` and `_assets`. Saved filters can create JSON files in `_Ulixes Filters`.
- Review import previews and reports. Imports, backups and exports can create additional files under the selected library, including `_migration` and `_exports`. Check your copies before deleting originals. Emptying trash includes nested items, attachments and files hidden by filters. Removal from Ulixes trash follows Obsidian’s deletion preference. You cannot restore these items in Ulixes. Recovery depends on the host and device.
- **Library → Version History** keeps automatic versions, settings and conflict drafts on this device. After a short pause the latest local draft is updated. The default interval for keeping separate versions is 5 minutes, with 12 automatic versions per sheet. Opening history or leaving the app can send the latest draft sooner when history sync is on. Lowering this count prunes older automatic versions on the next automatic save. Manual saves and conflicts are retained until you delete them. Existing preferences are preserved.
- When Ulixes first assigns a sheet ID on this device, it can carry over earlier versions after verifying the sheet. If an older update or a different device assigned the ID, export all local versions on the original device and search the backup for a line of text. Keep the backup private. Ulixes will not attach or upload unverified versions.
- Open **Versions…** to read and compare versions. From the list, save the current version or export all local versions of this sheet to one Markdown file. From Version or Changes, use the buttons below the preview to save a new sheet or restore a version whose text differs. The trash button at the left of the preview footer removes the selected version from this device only, after confirmation. Settings lets you export all local versions as JSON. On Mac, Ulixes tries to select the verified export in Finder. If Finder is unavailable, you can copy the path from the results dialog. Local history and manual exports contain unencrypted text. Exports may sync with the vault. Previously imported versions remain on this device. Legacy encrypted archives are neither opened nor deleted by the plugin.
- **Cross-Device Sync** is off by default. Enable it on each device to share existing and future text versions of sheets with stable IDs. The vault sync provider must copy the ordinary JSON files in `_Ulixes History`. In Obsidian Sync enable **Sync all other types** on both devices and restart Obsidian. Without a provider the files stay in this vault. Versions contain plain text, without attachments or separate credentials.
- Existing versions may include deleted or moved sheets. Disabling sync pauses transfers here without withdrawing shared copies. Re-enabling includes versions saved in the meantime. Clearing local history leaves shared files and other devices untouched. Re-enabling sync does not automatically restore previously received versions after clearing. Shared files and imported versions are outside local automatic version limits and can use additional storage.
- With automatic versions and cross-device history enabled, you can keep the sheet open. After a pause, Ulixes submits the latest saved revision for sharing within about five more seconds. Reconnecting also triggers checks. File transfer time depends on the vault sync provider. Ulixes combines independent changes throughout a verified common draft and retains both versions. Upgrading does not rewrite existing conflicts in bulk.
- If the sheet and its history arrive separately, Ulixes protects the draft while checking. New differences that remain unverified for about 16 seconds show **Edits saved**. For conflicting changes, use **Resolve** to choose each passage and preview the full result. The other device can dismiss its reminder when both the matching decision and the exact merged text arrive. Different new edits still need review.
- Automatic versions include text fingerprints from the start of editing and up to four recent pauses in writing. These travel with shared versions without uploading extra intermediate drafts. Divergence can go undetected if the devices missed a common starting point. Disabled automatic history, forced termination or insufficient storage may leave edits unrecorded.
- To stop using Ulixes, disable it in Community plugins. Your vault files remain. Deleting the plugin folder can remove custom settings and imported themes. Retain a separate backup and let sync finish before editing on another device.

## Import, export and compatibility

Ulixes creates the Notes and Projects folders automatically and preserves original dates when available. If sheets imported with an older version show the import date, the command palette offers **Restore original dates for imported sheets**. This resets dates for all imported sheets with saved dates in Notes and Projects, including modification dates from later edits.

Writing preferences sync automatically across devices using Ulixes 1.5.122 or later in the same vault. Your provider must transfer ordinary JSON files in `_Ulixes Filters/Preferences`. You can leave plugin configuration sync off. Preferences include imported and custom themes, selection, layout styling, text font, line spacing, focus width and the default goal. The focus width control is hidden on iPhone. Each device uses available fonts. Font files are never copied. Phones can select and remove themes. Edit colors on Mac.

Update all devices to 1.5.124 before merging older themes. Different palettes that shared an ID on first sync are kept separately. Matching names get numbers. Theme names can be up to 512 UTF-16 units. If settings sync pauses, keep both copies. Check free space and let your provider finish syncing. Ulixes can resend a recognized older copy of this device’s preferences. For a damaged or unfamiliar file, back up both versions and restore a verified copy of that device’s preferences through the provider before retrying. Do not replace the vault or the entire plugin configuration.

Each device writes its own file. Changes merge per preference and per theme ID. Simultaneous offline edits to the same item converge on one result. Use **Save As…** to keep both designs. Theme removal also syncs. The provider may retain earlier copies. This channel excludes window layout, device locks, library paths and renaming rules. A provider copying your entire configuration may transfer other settings separately. Version history requires separate consent.

The welcome window appears once in a new, empty library. Choose **Get started** to see the options. **Skip** or **Start Writing** opens the library without creating a sheet. **Import from Ulysses** opens the backup choices. **Import Documents** accepts files from Ulysses and other apps. To import later, go to **Settings → Ulixes → Library → Import**.

- **Ulysses Backup** accepts a backup ZIP or a .ulbackup folder.
- **Documents** accepts Markdown, plain text, TextPack and ZIP files. For TextBundles, select the folder containing them.
- If the phone only offers files or the folder structure is unavailable, compress the folder to ZIP first.

Review the preview before importing. Some proprietary formatting, metadata and themes convert only partially. Under **Writing → Editor theme**, select a theme to apply it immediately. The light and dark samples update as you switch. On Mac, **Customize colors…** opens the color editor. Use **Save As** for built-in or imported themes. On your own themes, **Save** updates the current theme and **Save As…** creates a new one with a different name. Select an imported or custom theme to see **Remove theme…**. Removing it switches back to Freestraction. To import editor colors, select a local `.ultheme` under **Editor theme**. No third-party theme files are supplied.

**Library → Folders & Naming** lets you choose folders, follow title changes for imported sheets and review names for untitled local sheets. **Library → Import** lets you restore original dates from import records. This replaces later modification dates and requires confirmation.

Markdown export writes a sheet or a merged draft to the vault. Resolvable local attachments are packaged with relative links in a ZIP. Extract it and keep the assets beside the Markdown. Check warnings for missing references. **Share project** prepares an editable `.ulixes.zip` containing separate sheets, groups, notes, material, templates and referenced files. Ulixes checks the ZIP against its importer before sharing. Unsupported attachments such as SVG and JSON can prevent export. Save native documents first. Files referenced only inside a Canvas or Base may be missing. Check for private information before sharing. It excludes trash and is not a full vault backup. Use **Import project copy** to reopen it. Desktop PDF export invokes Obsidian's PDF command and a project export may also create a merged sheet.

This build uses vault exports on desktop and mobile. It does not provide a native desktop Save As dialog or file encryption. Use your device lock. System sharing, PDF, editor actions and optional Notebook Navigator integration depend on host capabilities. Some integrations rely on Obsidian commands or workspace elements that can change with updates.

## Privacy

No account, subscription, telemetry or remote processing is required by Ulixes. Import and attachment pickers read the files you choose, including files outside the vault. The optional **Browse themes** link opens [the theme gallery](https://styles.ulysses.app/themes) in your browser. Opening links and embedded remote resources can contact their respective sites. If text sharing fails, copying the body requires separate confirmation. Clipboard actions, sharing and PDF destinations use the system or Obsidian when requested. Your configured sync services can copy vault content, exports, history backups and plugin settings to other devices. Ulixes is an independent plugin with no official affiliation with Obsidian or Ulysses.

## Build

Use Node.js 24 and npm. Run `npm ci`, then `npm run build`. The three release assets are `main.js`, `manifest.json` and `styles.css`, attached separately to the release tagged with the exact manifest version. Run `npm run check` for the recommended Obsidian lint rules, tests, build and local packaging checks. The complete developer test suite uses macOS plutil for legacy converter fixtures. The converter is developer tooling and is not bundled into the plugin. The build does not publish or install anything.

[MIT license](../LICENSE) · [Bundled dependencies and icon licenses](../THIRD_PARTY_NOTICES.md) · [Test fixture attribution](../tests/fixtures/ATTRIBUTION.md)

## iCloud Drive

Wait for sync to finish before importing. For offline access, you can choose Keep Downloaded for the entire vault in Finder or Files. New libraries use `Ulixes/Notes` and `Ulixes/Projects`. Updating the plugin does not move an existing library.
