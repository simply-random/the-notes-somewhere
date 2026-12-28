// Writes public/third-party-notices.txt: the license of every package that ships in the built app or runs
// in the server. Run by `npm run build`, so the copy in dist/ always matches package-lock.json.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'));
// Build tools whose code ends up in the output (the service worker, and the module loader).
const BUNDLED_TOOLS = /^node_modules\/(workbox-[\w-]+|vite|vite-plugin-pwa)$/;
// Things the packages' own metadata doesn't say.
const NOTES = {
  '@tesseract.js-data/eng': 'The trained data comes from https://github.com/tesseract-ocr/tessdata_best (Apache-2.0).',
  'tesseract.js-core': 'WebAssembly build of Tesseract OCR (Apache-2.0) and the libraries it uses, including Leptonica (BSD-2-Clause, http://www.leptonica.org).',
  elkjs: 'Used unmodified, under EPL-2.0. Source code: https://github.com/kieler/elkjs and https://github.com/eclipse-elk/elk',
  dompurify: 'Used unmodified, under Apache-2.0.',
  'web-push': 'Used unmodified. Source code: https://github.com/web-push-libs/web-push',
};

const byText = new Map(); // license text → package headings
for (const [path, meta] of Object.entries(packages)) {
  if (!path || (meta.dev && !BUNDLED_TOOLS.test(path)) || !existsSync(join(path, 'package.json'))) continue;
  const pkg = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
  const files = readdirSync(path).filter((f) => /^(licen[cs]e|copying|notice|unlicense)/i.test(f)).sort();
  const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
  const text = files.length
    ? files.map((f) => readFileSync(join(path, f), 'utf8').replace(/\r\n/g, '\n').trim()).join('\n\n')
    : `(The package has no license file. Its metadata says: license ${meta.license ?? pkg.license}${author ? `, author ${author}` : ''}.)`;
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  const heading = [`${pkg.name} ${pkg.version} (${meta.license ?? pkg.license ?? 'see below'})`, repo && `  ${repo}`, NOTES[pkg.name] && `  ${NOTES[pkg.name]}`];
  byText.set(text, [...(byText.get(text) ?? []), heading.filter(Boolean).join('\n')]);
}

const rule = '='.repeat(80);
const sections = [...byText].map(([text, heads]) => `${rule}\n${[...new Set(heads)].join('\n')}\n${rule}\n\n${text}\n`);
writeFileSync(
  'public/third-party-notices.txt',
  `The Notes, Somewhere includes the following third-party software.\n\n${sections.join('\n')}`,
);
console.log(`Third-party notices: ${[...byText.values()].flat().length} packages.`);
