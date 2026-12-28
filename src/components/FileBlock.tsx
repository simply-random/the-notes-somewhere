import type { Block } from '../store/docs';
import { formatSize, isSafeViewable, openDataUrl, saveDataUrl } from '../store/files';

function fileIcon(name: string, mime: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (mime === 'application/pdf' || ext === 'pdf') return '📕';
  if (['xls', 'xlsx', 'csv', 'ods'].includes(ext)) return '📊';
  if (['doc', 'docx', 'odt', 'rtf', 'txt', 'md'].includes(ext)) return '📝';
  if (['ppt', 'pptx', 'odp'].includes(ext)) return '📽';
  if (['zip', '7z', 'rar', 'gz', 'tar'].includes(ext)) return '🗜';
  if (mime.startsWith('audio/')) return '🎵';
  if (mime.startsWith('video/')) return '🎬';
  if (mime.startsWith('image/')) return '🖼';
  return '📎';
}

/** Types the browser can safely show inline (excludes HTML/SVG/XML). */
const viewable = (mime: string) => isSafeViewable(mime);

/** An attached file on the page: its name and size, with Open and Download. */
export function FileCard({ block, data, decryptKey, onDelete }: { block: Block; data: string | undefined; decryptKey?: CryptoKey | null; onDelete: () => void }) {
  const name = block.name || 'file';
  const mime = block.mime || '';

  const download = async () => {
    if (data) await saveDataUrl(data, name, mime, decryptKey);
  };
  const open = async () => {
    if (data) await openDataUrl(data, mime, name, decryptKey);
  };

  return (
    <div
      className="file-card"
      tabIndex={0}
      title={name}
      onDoubleClick={() => void (viewable(mime) ? open() : download())}
      onKeyDown={(e) => {
        if (e.key === 'Delete' || e.key === 'Backspace') onDelete();
        if (e.key === 'Enter') void (viewable(mime) ? open() : download());
      }}
    >
      <span className="file-icon">{fileIcon(name, mime)}</span>
      <span className="file-meta">
        <span className="file-name">{name}</span>
        <span className="r-path">{data ? formatSize(block.size ?? 0) : 'File data missing'}</span>
      </span>
      {viewable(mime) && (
        <button title="Open in a new tab" disabled={!data} onClick={() => void open()}>
          Open
        </button>
      )}
      <button title="Save a copy" disabled={!data} onClick={() => void download()}>
        ⤓
      </button>
    </div>
  );
}
