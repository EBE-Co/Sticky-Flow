// Download the self-hosted font binaries used by StickyFlow into
// `client/public/assets/fonts/` (Task 15.1). This avoids depending on the
// Google Fonts CDN at runtime; the binaries are committed to the repo and this
// script only needs to be re-run to refresh them.
//
// Run: `npm run sync:fonts --workspace @kanban/client`
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dest = resolve(here, '..', 'public', 'assets', 'fonts');

// Pinned Google Fonts woff2 URLs (subset files actually referenced by index.css).
const FONTS = {
  'inter-latin.woff2':
    'https://fonts.gstatic.com/s/inter/v20/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2',
  'inter-latin-ext.woff2':
    'https://fonts.gstatic.com/s/inter/v20/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa25L7SUc.woff2',
  'inter-vietnamese.woff2':
    'https://fonts.gstatic.com/s/inter/v20/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa2pL7SUc.woff2',
  'permanent-marker-latin.woff2':
    'https://fonts.gstatic.com/s/permanentmarker/v16/Fh4uPib9Iyv2ucM6pGQMWimMp004La2Cfw.woff2',
  'material-symbols-outlined.woff2':
    'https://fonts.gstatic.com/s/materialsymbolsoutlined/v342/kJF1BvYX7BgnkSrUwT8OhrdQw4oELdPIeeII9v6oDMzByHX9rA6RzaxHMPdY43zj-jCxv3fzvRNU22ZXGJpEpjC_1v-p_4MrImHCIJIZrDCvHOej.woff2',
};

const WOFF2_MAGIC = 'wOF2';

mkdirSync(dest, { recursive: true });

let failures = 0;
for (const [name, url] of Object.entries(FONTS)) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.subarray(0, 4).toString('latin1') !== WOFF2_MAGIC) {
      throw new Error('downloaded file is not a valid woff2 binary');
    }
    writeFileSync(join(dest, name), buf);
    console.log(`[sync-fonts] ${name} (${buf.length} bytes)`);
  } catch (err) {
    failures += 1;
    console.error(`[sync-fonts] failed ${name}: ${err.message}`);
  }
}

if (failures > 0) {
  console.error(`[sync-fonts] ${failures} font(s) failed to download.`);
  process.exit(1);
}
console.log(`[sync-fonts] all fonts saved -> ${dest}`);
