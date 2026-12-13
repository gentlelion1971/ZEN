// Files attached to a message: image thumbnails (click to open the full
// ORIGINAL in an in-app viewer) and file cards (click to open the
// original — in-app preview for plain text, otherwise with the system's
// default application). The bubble shows the derived thumbnail; the
// original is what opens. Attachments load from their stored path via
// attachments:get; an optimistic message carries data URLs directly so
// the thumbnail shows before the message list reloads.
//
// A file OpenBuddy itself created (v0.2.23, createdFile) renders as a
// different card: it shows the REAL absolute path in the "OpenBuddy
// Files" folder plus Open and Open-folder buttons, so the user can get
// to the file instead of trusting a claimed path.
// All code, comments, log messages and docs in this project are English only.

import React, { useEffect, useState } from 'react';
import type { MessageAttachment } from '../../../preload/preload.js';

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Plain-text types the app can preview in-app; anything else opens externally. */
export function isPreviewableText(mimeType: string): boolean {
  const mime = mimeType.toLowerCase();
  return mime.startsWith('text/') || mime === 'application/json';
}

function base64ToText(dataUrl: string): string {
  const base64 = dataUrl.split(',')[1] ?? '';
  try {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return '';
  }
}

function AttachmentImage({
  attachment,
  onOpen,
}: {
  attachment: MessageAttachment;
  onOpen: (dataUrl: string) => void;
}) {
  const [thumbUrl, setThumbUrl] = useState<string | null>(attachment.thumbnailDataUrl ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (attachment.thumbnailDataUrl) {
      setThumbUrl(attachment.thumbnailDataUrl);
      return;
    }
    let alive = true;
    window.agent.attachments
      .get(attachment.thumbnailPath ?? attachment.storedPath)
      .then((res) => {
        if (!alive) return;
        if (res) setThumbUrl(res.dataUrl);
        else setFailed(true);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [attachment]);
  if (failed) {
    return (
      <div className="file-card">
        <span className="file-body">
          <span className="file-name">{attachment.filename}</span>
          <span className="file-meta">Image could not be loaded.</span>
        </span>
      </div>
    );
  }
  if (!thumbUrl) return <span className="muted">Loading image…</span>;
  return (
    <button
      className="attachment-thumb"
      onClick={() => {
        // The ORIGINAL is what opens, not the thumbnail.
        if (attachment.dataUrl) {
          onOpen(attachment.dataUrl);
          return;
        }
        window.agent.attachments
          .get(attachment.storedPath)
          .then((res) => {
            if (res) onOpen(res.dataUrl);
            else setFailed(true);
          })
          .catch(() => setFailed(true));
      }}
      title={`Open original: ${attachment.filename}`}
      aria-label={`Open original image ${attachment.filename}`}
    >
      <img src={thumbUrl} alt={attachment.filename} />
    </button>
  );
}

function FileCard({
  attachment,
  onOpenText,
}: {
  attachment: MessageAttachment;
  onOpenText: (text: string) => void;
}) {
  const open = async () => {
    if (isPreviewableText(attachment.mimeType)) {
      const res = attachment.dataUrl
        ? { dataUrl: attachment.dataUrl }
        : await window.agent.attachments.get(attachment.storedPath).catch(() => null);
      if (res) onOpenText(base64ToText(res.dataUrl));
      return;
    }
    // Anything the app cannot preview opens with the system's default app.
    await window.agent.attachments.open(attachment.storedPath).catch(() => undefined);
  };
  return (
    <button className="file-card" onClick={() => void open()} title={`Open original: ${attachment.filename}`}>
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
      </svg>
      <span className="file-body">
        <span className="file-name">{attachment.filename}</span>
        <span className="file-meta">{formatFileSize(attachment.size)}</span>
      </span>
    </button>
  );
}

/** A file OpenBuddy itself created (v0.2.23): shows the REAL absolute
 *  path plus Open and Open-folder buttons. Not a single click target —
 *  the two buttons are the way to the file. */
function CreatedFileCard({ attachment }: { attachment: MessageAttachment }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="file-card created-file-card" title={attachment.storedPath}>
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
      </svg>
      <span className="file-body">
        <span className="file-name">{attachment.filename}</span>
        <span className="file-meta">
          {formatFileSize(attachment.size)} · {attachment.storedPath}
        </span>
        {failed && <span className="file-meta">Could not open the file.</span>}
      </span>
      <span className="file-actions">
        <button
          className="btn"
          onClick={() => void window.agent.outputFiles.open(attachment.storedPath).catch(() => setFailed(true))}
        >
          Open
        </button>
        <button
          className="btn"
          onClick={() => void window.agent.outputFiles.showInFolder(attachment.storedPath).catch(() => setFailed(true))}
        >
          Open folder
        </button>
      </span>
    </div>
  );
}

export default function MessageAttachments({ attachments }: { attachments: MessageAttachment[] }) {
  const [lightbox, setLightbox] = useState<{ dataUrl: string; filename: string } | null>(null);
  const [textView, setTextView] = useState<{ filename: string; text: string } | null>(null);
  if (!attachments || attachments.length === 0) return null;
  return (
    <>
      <div className="msg-attachments">
        {attachments.map((a, i) =>
          a.createdFile ? (
            <CreatedFileCard key={a.storedPath || `${a.filename}-${i}`} attachment={a} />
          ) : a.kind === 'image' ? (
            <AttachmentImage
              key={a.storedPath || `${a.filename}-${i}`}
              attachment={a}
              onOpen={(dataUrl) => setLightbox({ dataUrl, filename: a.filename })}
            />
          ) : (
            <FileCard
              key={a.storedPath || `${a.filename}-${i}`}
              attachment={a}
              onOpenText={(text) => setTextView({ filename: a.filename, text })}
            />
          ),
        )}
      </div>
      {lightbox && (
        <div className="modal-backdrop" onClick={() => setLightbox(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 720 }}>
            <h3>{lightbox.filename}</h3>
            <img src={lightbox.dataUrl} alt={lightbox.filename} style={{ width: '100%', borderRadius: 8 }} />
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button className="btn" onClick={() => setLightbox(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {textView && (
        <div className="modal-backdrop" onClick={() => setTextView(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 640 }}>
            <h3>{textView.filename}</h3>
            <pre
              style={{
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: '55vh',
                overflowY: 'auto',
                fontSize: 13,
                margin: 0,
              }}
            >
              {textView.text.slice(0, 50000)}
              {textView.text.length > 50000 ? '\n[Preview truncated.]' : ''}
            </pre>
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button className="btn" onClick={() => setTextView(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
