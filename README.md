# Holy War Warcraft III Map

Репозиторий с исходниками карты Warcraft III и готовой сборкой.

Текущая готовая версия:

- `dist/HOLY_WAR_3.72_fix3.w3x`

## Структура

- `source/` - распакованные файлы карты из текущей готовой версии.
- `source/war3map.j` - основной JASS-скрипт карты.
- `source/war3map.w3u`, `source/war3map.w3a` и другие `war3map.*` - объектные данные карты.
- `source/war3mapImported/` и импортированные `.blp/.mdx` - модели, текстуры и импортированные ресурсы.
- `dist/` - готовые `.w3x` файлы.
- `tools/` - локальные инструменты для чтения и сборки MPQ.
- `scripts/build.mjs` - сборка карты из `source/`.

## Как собрать карту

Нужен Node.js.

```powershell
cd C:\path\to\HolyWar-GitHub
npm.cmd install
npm.cmd run build
```

После сборки карта появится в:

```text
build/HOLY_WAR_3.72_fix3_rebuilt.w3x
```

Можно задать имя выходного файла и внутреннее имя карты:

```powershell
npm.cmd run build -- HOLY_WAR_3.72_fix4.w3x HOLY_WAR_3.72_fix4
```

Если `npm` в PowerShell ругается на execution policy, используй именно `npm.cmd` или запускай сборку напрямую:

```powershell
node scripts/build.mjs
```