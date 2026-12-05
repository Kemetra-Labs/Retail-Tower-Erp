# VNext fonts: provenance and licence

Both families are licensed under the **SIL Open Font License 1.1** (https://openfontlicense.org).
The full licence texts and copyright lines are in `public/licenses/vnext-fonts-OFL.txt` (this notice sits beside it), which
Vite copies to `dist/licenses/` so both notices ship with every build.

| Family | Source package (npm) | Copyright line | Reserved Font Name |
|---|---|---|---|
| IBM Plex Sans Arabic | `@fontsource/ibm-plex-sans-arabic` 5.3.0 | Copyright 2019 IBM Corp. All rights reserved. | none declared |
| Readex Pro | `@fontsource/readex-pro` 5.3.0 | Copyright 2019 The Readex Pro Project Authors (https://github.com/ThomasJockin/readexpro) | none declared |

The `.woff2` files in `src/next/fonts` are the unmodified upstream files (no subsetting or editing by this
project). `VNext Plex` and `VNext Readex` are CSS `@font-face` aliases only. The fonts are
bundled, not sold by themselves, and not served from a third-party host.

Licence verified on 2026-12-05 under RT-1717. The owner approved the typography subject to this
verification (RT-1716 decision list); the verification result is recorded on RT-1717.

## SHA-256 of the bundled files

| File | SHA-256 |
|---|---|
| `ibm-plex-sans-arabic-arabic-400-normal.woff2` | `6010e7fd0dce5d527583951750728cbe3c895efbd16aa0f809ab8c824878c9d8` |
| `ibm-plex-sans-arabic-arabic-600-normal.woff2` | `16734a5adb27b0f363e566cbbeacec480da0dc0baa19c8f0053251c2e2bc0eac` |
| `ibm-plex-sans-arabic-arabic-700-normal.woff2` | `04c730b4292731ccedadd5bd80756124364ae4923895145d9cd7b1f28e443de1` |
| `ibm-plex-sans-arabic-latin-400-normal.woff2` | `9ed8dcb02e6c7246de4c120295fafa39a7bb73085f4951a4524a07dc911069f2` |
| `ibm-plex-sans-arabic-latin-600-normal.woff2` | `63f4757271e403f7baec0862f284ffaa4560ea6096ba9fe8bc6e585ca656e724` |
| `ibm-plex-sans-arabic-latin-700-normal.woff2` | `ae2d59f91ecf9f7ed279e4a1fc1a9da8170fb0ce5b9152917a8f759033f5777c` |
| `readex-pro-arabic-600-normal.woff2` | `39fb881337d3851641a90884a0ef4666ab426627bb03871cd03f875b16b1bb54` |
| `readex-pro-latin-600-normal.woff2` | `d6318c6fc4b259ecad6c62f16b8ece2ed62e7e3a12da66920a67b2994be4260e` |
