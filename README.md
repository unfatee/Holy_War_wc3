# Holy War Warcraft III Map

Repository with the Warcraft III map source files and a ready-to-play build.

Current ready version:

- `dist/HOLY_WAR_3.72_fix3.w3x`

## Structure

- `source/` - unpacked map files from the current ready version.
- `source/war3map.j` - main JASS script of the map.
- `source/war3map.w3u`, `source/war3map.w3a`, and other `war3map.*` files - map object data.
- `source/war3mapImported/` and imported `.blp/.mdx` files - models, textures, and imported resources.
- `dist/` - ready `.w3x` files.
- `tools/` - local tools for reading and building MPQ archives.
- `scripts/build.mjs` - builds the map from `source/`.

## How to Build the Map

Node.js is required.

```powershell
cd C:\path\to\HolyWar-GitHub
npm.cmd install
npm.cmd run build
```

After the build, the map will appear here:

```text
build/HOLY_WAR_3.72_fix3_rebuilt.w3x
```

You can specify the output file name and the internal map name:

```powershell
npm.cmd run build -- HOLY_WAR_3.72_fix4.w3x HOLY_WAR_3.72_fix4
```

If `npm` in PowerShell complains about execution policy, use `npm.cmd` specifically, or run the build directly:

```powershell
node scripts/build.mjs
```

## Disclaimer

This is a custom Warcraft III map created for educational/non-commercial purposes.

Warcraft III and related assets belong to Blizzard Entertainment.
This repository is not affiliated with or endorsed by Blizzard Entertainment.

Do not reuse third-party models, icons, music, or other assets from this map without permission from their original authors.
