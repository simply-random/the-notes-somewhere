// Makes a private certificate authority (CA) and an HTTPS certificate for the notes server.
//
//   node server/make-cert.mjs <hostname-or-IP> [more names...]
//   e.g. node server/make-cert.mjs 10.0.0.25 notes-host notes-host.corp.local
//
// Writes server/certs/:
//   ca.crt        install this ONE file on each phone/PC as a trusted certificate (see server/README.md)
//   ca.key        keep private: only needed to issue a new server certificate later
//   server.crt, server.key   used by the server
// The CA is reused if it already exists, so re-running (e.g. for a new IP) needs no reinstall on phones.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import { generate } from 'selfsigned';

const names = process.argv.slice(2);
if (!names.length) {
  console.error('Usage: node server/make-cert.mjs <hostname-or-IP> [more names...]');
  process.exit(1);
}
const dir = join(dirname(fileURLToPath(import.meta.url)), 'certs');
mkdirSync(dir, { recursive: true });
const day = 24 * 3600 * 1000;

let ca;
if (existsSync(join(dir, 'ca.crt')) && existsSync(join(dir, 'ca.key'))) {
  ca = { cert: readFileSync(join(dir, 'ca.crt'), 'utf8'), key: readFileSync(join(dir, 'ca.key'), 'utf8') };
  console.log('Reusing existing CA (no need to reinstall it on devices).');
} else {
  const made = await generate([{ name: 'commonName', value: 'Notes Private CA' }], {
    algorithm: 'sha256',
    keySize: 2048,
    notAfterDate: new Date(Date.now() + 3650 * day),
    extensions: [
      { name: 'basicConstraints', cA: true, critical: true },
      { name: 'keyUsage', keyCertSign: true, cRLSign: true, digitalSignature: true, critical: true },
    ],
  });
  ca = { cert: made.cert, key: made.private };
  writeFileSync(join(dir, 'ca.crt'), ca.cert);
  writeFileSync(join(dir, 'ca.key'), ca.key);
  console.log('Made a new CA: server/certs/ca.crt');
}

// Apple rejects server certificates valid for more than 398 days.
const server = await generate([{ name: 'commonName', value: names[0] }], {
  algorithm: 'sha256',
  keySize: 2048,
  notAfterDate: new Date(Date.now() + 397 * day),
  ca,
  extensions: [
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: names.map((n) => (isIP(n) ? { type: 7, ip: n } : { type: 2, value: n })) },
  ],
});
writeFileSync(join(dir, 'server.crt'), server.cert);
writeFileSync(join(dir, 'server.key'), server.private);
console.log(`Server certificate for ${names.join(', ')} (valid 397 days): server/certs/server.crt`);
