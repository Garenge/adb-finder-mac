# ADB Finder

Fast macOS desktop file manager for Android devices powered by ADB, built with Electron, React, TypeScript, and Vite.

## Features

- **USB & Wireless ADB**: Auto-detect connected Android devices, switch USB devices to Wi-Fi ADB in one click, or connect/pair via IP & port (Android 11+ pairing supported).
- **Desktop-style File Browsing**: Breadcrumb navigation, editable path bar (`⌘L`), quick sidebar shortcuts, directory filtering, sorting (name / size / modified), hidden files toggle (`⇧⌘.`), and blank-area context menu.
- **Intuitive Drag & Drop**:
  - Drag files or folders onto subfolders, breadcrumbs, or sidebar shortcuts to move within the device.
  - Drag external files from macOS Finder into the window to upload.
  - Hold `⌥ (Option)` + drag a file to export it directly to Finder.
- **Visual Folder Picker**: Interactive folder browser modal for Move To / Copy To with inline folder creation.
- **Quick Preview & Device Operations**: Spacebar Quick Look for images/text, open with Mac default app, on-device archive inspection & extraction, batch copy/cut/paste (`⌘C`/`⌘X`/`⌘V`/`⌥⌘V`), rename, and delete.

## Development

```bash
pnpm install
pnpm run dev
```

## Build & Package (macOS)

```bash
pnpm run build
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm run pack
```

The packaged app will be output to `release/mac-arm64/ADB Finder.app`.
