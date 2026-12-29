import { useEffect, useRef, useState } from "react";
import { File, FileText, Image, LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { Attachment } from "@/lib/chat";
import { useI18n } from "@/lib/i18n";
import { useApp } from "@/lib/state";
import { fileIssue, type AttachmentIssue, type DraftFile } from "./useAttachmentDrafts";

function AttachmentCard({ name, size, file, issue, pending, visible, remove }: {
  name: string;
  size: number;
  file?: Attachment;
  issue?: AttachmentIssue;
  pending?: boolean;
  visible: boolean;
  remove?: () => void;
}) {
  const { t: { chatFiles: t }, dates } = useI18n();
  const { client } = useApp();
  const item = useRef<HTMLLIElement>(null);
  const objectURL = useRef<string>(undefined);
  const [preview, setPreview] = useState<{ url?: string; error?: AttachmentIssue }>();
  const [near, setNear] = useState(false);
  const [open, setOpen] = useState(false);
  const previewId = file?.id;
  const previewType = file?.kind === "pdf" ? "image/jpeg" : file?.kind === "image" ? file.media_type : undefined;

  useEffect(() => {
    const target = item.current;
    if (!visible || !previewId || !previewType || issue || !target) {
      setNear(false);
      setOpen(false);
      return;
    }
    if (typeof IntersectionObserver !== "function") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      const entry = entries.at(-1);
      if (entry) setNear(entry.isIntersecting);
    }, { root: target.closest(".chat-files-draft, [role=log]"), rootMargin: "400px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [previewId, previewType, issue, visible]);

  const keepPreview = visible && (near || open);
  useEffect(() => {
    setPreview(undefined);
    if (!keepPreview || !previewId || !previewType || issue) return;
    let cancelled = false;
    client.chatAttachment(previewId).then(bytes => {
      if (cancelled) return;
      objectURL.current = URL.createObjectURL(new Blob([bytes], { type: previewType }));
      setPreview({ url: objectURL.current });
    }).catch(error => {
      if (!cancelled) setPreview({ error: fileIssue(error) });
    });
    return () => {
      cancelled = true;
      releasePreview();
    };
  }, [client, previewId, previewType, issue, keepPreview]);

  function releasePreview() {
    if (objectURL.current) URL.revokeObjectURL(objectURL.current);
    objectURL.current = undefined;
  }

  const label = name || t.unnamed;
  const Icon = file?.kind === "image" ? Image : file ? FileText : File;
  const problem = issue ?? preview?.error;
  return <li ref={item} className="chat-file">
    {preview?.url ? <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className="chat-file-preview" aria-label={t.preview(label)}>
          <img src={preview.url} alt="" onError={() => {
            releasePreview();
            setOpen(false);
            setPreview({ error: "no_preview" });
          }}/>
        </button>
      </DialogTrigger>
      <DialogContent className="chat-file-dialog" aria-describedby={undefined}>
        <DialogTitle className="pr-10">{label}</DialogTitle>
        <img src={preview.url} alt={label}/>
      </DialogContent>
    </Dialog> : <div className="chat-file-preview" aria-hidden="true"><Icon size={18}/></div>}
    <div className="min-w-0 flex-1">
      <b className="block truncate" title={label}>{label}</b>
      <small className="block text-muted-foreground">{file && <>{t.kinds[file.kind]} · </>}{dates.fileSize(Math.max(size, 100))}</small>
      {pending && <small role="status" className="flex items-center gap-1">
        <LoaderCircle size={12} className="motion-safe:animate-spin" aria-hidden="true"/>{t.preparing}
      </small>}
      {problem && <small role={issue ? "alert" : undefined} className="block">{t.errors[problem]}</small>}
    </div>
    {remove && <Button type="button" variant="ghost" size="icon-sm" onClick={remove} aria-label={t.remove(label)}>
      <X/>
    </Button>}
  </li>;
}

export function DraftAttachments({ cards, visible, remove }: {
  cards: readonly DraftFile[]; visible: boolean; remove: (card: DraftFile) => void;
}) {
  const { t } = useI18n();
  return <ul className="chat-files chat-files-draft" aria-label={t.chatFiles.list}>
    {cards.map(card => <AttachmentCard key={card.key} name={card.name} size={card.size}
      file={card.attachment} issue={card.error} pending={!card.attachment && !card.error}
      visible={visible} remove={() => remove(card)}/>)}
  </ul>;
}

export function SentAttachments({ files, visible }: { files: Attachment[]; visible: boolean }) {
  const { t } = useI18n();
  return <ul className="chat-files" aria-label={t.chatFiles.list}>
    {files.map(file => <AttachmentCard key={file.id} name={file.name} size={file.size} file={file} visible={visible}/>)}
  </ul>;
}
