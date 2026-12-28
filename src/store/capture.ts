/** Builds editor content (TipTap JSON) from text and a link shared from another app. */

interface TextNode {
  type: 'text';
  text: string;
  marks?: { type: 'link'; attrs: { href: string } }[];
}

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

/** A line of text with every web address in it made a link. */
function linkify(line: string): TextNode[] {
  const out: TextNode[] = [];
  let last = 0;
  for (const m of line.matchAll(URL_RE)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ type: 'text', text: line.slice(last, i) });
    out.push({ type: 'text', text: m[0], marks: [{ type: 'link', attrs: { href: m[0] } }] });
    last = i + m[0].length;
  }
  if (last < line.length) out.push({ type: 'text', text: line.slice(last) });
  return out;
}

/** One paragraph per line of `text`, then `url` (unless the text already contains it). Null when both are empty. */
export function shareContent(text: string, url: string): unknown[] | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const u = url.trim();
  if (u && !text.includes(u)) lines.push(u);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  while (lines.length && !lines[0].trim()) lines.shift();
  if (!lines.length) return null;
  return lines.map((line) => (line.trim() ? { type: 'paragraph', content: linkify(line) } : { type: 'paragraph' }));
}

/** A PowerShell script that adds a Start menu shortcut with a global key (Ctrl+Alt+Q) opening the capture window. */
export function captureSetupScript(): string {
  const url = new URL(`${import.meta.env.BASE_URL}?capture`, location.href).href;
  return [
    `$url = '${url.replace(/'/g, "''")}';`,
    '$browsers = @("${env:ProgramFiles(x86)}\\Microsoft\\Edge\\Application\\msedge.exe", "$env:ProgramFiles\\Microsoft\\Edge\\Application\\msedge.exe", "$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe", "$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe");',
    '$exe = $browsers | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1;',
    "if (-not $exe) { Write-Host 'Neither Microsoft Edge nor Google Chrome was found.' } else {",
    "  $lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Notes quick capture.lnk';",
    '  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk);',
    '  $s.TargetPath = $exe;',
    '  $s.Arguments = "--app=$url --window-size=520,400";',
    "  $s.Hotkey = 'CTRL+ALT+Q';",
    "  $s.Description = 'Write a quick note';",
    '  $s.Save();',
    "  Write-Host 'Done. Press Ctrl+Alt+Q anywhere in Windows to write a quick note.'",
    '}',
  ].join('\r\n');
}
