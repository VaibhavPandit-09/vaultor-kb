import {useMemo,type ReactNode} from 'react';
import type {JSONContent} from '@tiptap/core';
import {Cloud, X} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import NoteOrientation from '../components/NoteOrientation';
import {PreviewBoundary} from '../components/editor/LinkedPreviewBudget';
import {previewBudget} from '../components/editor/linkedPreviewLimits';
import {SharedNoteDocuments} from '../lib/sharedNoteDocuments';
import NextEditor from './NextEditor';

export default function SyncedNotePane({id, path, markdown, content, readOnlyReason, busy, dirty, pending,
  connection, error, conflict, onlineMarkdown, changed, save, sync, close, conflictActions}: {
  id: string; path: string; markdown: string; content?: JSONContent | null; readOnlyReason?: string;
  busy: boolean; dirty: boolean; pending: boolean; connection: boolean; error: string;
  conflict?: string; onlineMarkdown?: string | null;
  changed: (document: JSONContent) => void; save: () => void; sync?: () => void;
  close: () => void; conflictActions?: ReactNode;
}) {
  const documents = useMemo(() => new SharedNoteDocuments(), []);
  const title = path.split('/').at(-1) ?? path;
  return <section className="next-pane workspace-note-pane next-synced-note" aria-label="Synced note"
    onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        if (dirty && !busy) save();
      }
    }}>
    <div className="next-document note-transform">
      <NoteOrientation organizationLabel="Synced Library" tagCount={0} identity={<div className="next-note-bar">
        <Cloud size={16}/><input className="note-title" aria-label="Synced note title" readOnly value={title} title={path}/>
        <div className="next-note-actions">
          <button className="library-button" disabled={!dirty || busy} onClick={save}>Save locally</button>
          {sync && <button className="library-button" disabled={dirty || busy || !pending || !connection || Boolean(conflict)} onClick={sync}>Sync now</button>}
          <button className="browse-icon-button" aria-label="Close synced note" disabled={busy || dirty} onClick={close}><X size={16}/></button>
        </div>
      </div>}>
        <div className="next-linked-state"><span title={path}>{path}</span>
          <small role="status">{dirty ? 'Unsaved changes' : pending ? (sync ? 'Changes waiting to sync' : 'Saved locally · Sync unavailable') : 'Available offline'}
            {sync && !connection && ' · Reconnect to sync'}</small></div>
      </NoteOrientation>
      {error && <p role="alert" className="next-error">{error}</p>}
      {conflict && <div className="next-linked-state">
        <p role="status">{conflict}</p>
        <details><summary>Review conflicting changes</summary>
          <pre>{onlineMarkdown ?? 'This file is missing online.'}</pre>
          {conflictActions}
        </details>
      </div>}
      {content ? <NextEditor note={{id,title,revision:0,content}} pane={0} documents={documents} locked={busy}
        changed={capture => changed(capture())} followLink={() => {}}/>
        : <><p className="next-linked-state" role="status">{readOnlyReason ?? 'This file is available to read.'}</p>
          <PreviewBoundary key={id} source={markdown}>
            <div className="prose dark:prose-invert next-source-preview" aria-label="Read-only Markdown preview">
              <ReactMarkdown remarkPlugins={[remarkGfm,previewBudget]}
                components={{img:({alt})=><span>{alt || 'Image attachment unavailable'}</span>,a:({children})=><span>{children}</span>}}>
                {markdown}
              </ReactMarkdown>
            </div>
          </PreviewBoundary></>}
    </div>
  </section>;
}
