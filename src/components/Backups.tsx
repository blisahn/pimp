import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import type { BackupStatus, DateString, Snapshot } from "@/lib/model";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";

type Restore = (day: DateString) => Promise<boolean>;

function RestoreButton({ day, busy, restore }: { day: DateString; busy: boolean; restore: Restore }) {
  const { t, dates } = useI18n();
  const [open, setOpen] = useState(false);
  return <AlertDialog open={open} onOpenChange={next => { if (!busy) setOpen(next); }}>
    <AlertDialogTrigger asChild>
      <Button variant="outline" size="sm" disabled={busy}>{t.restoreBackup}</Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t.restoreBackupTitle(dates.date(day))}</AlertDialogTitle>
        <AlertDialogDescription>{t.restoreBackupHelp}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={busy}>{t.cancel}</AlertDialogCancel>
        <Button variant="destructive" disabled={busy} onClick={async () => {
          await restore(day);
          setOpen(false);
        }}>{t.restoreBackup}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

export function Backups({ loadStatus, restore, busy, snapshot, embedded = false }: {
  // The settings window supplies the heading and scrolls as a whole.
  embedded?: boolean;
  loadStatus: () => Promise<BackupStatus>;
  restore: Restore;
  busy: boolean;
  snapshot?: Snapshot;
}) {
  const { t, dates } = useI18n();
  const [status, setStatus] = useState<BackupStatus>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    loadStatus().then(result => {
      if (active) {
        setStatus(result);
        setFailed(false);
      }
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [loadStatus, snapshot]);

  const latest = status?.backups[0];
  if (!snapshot && !latest && !failed) return null;
  return <section className={embedded ? "grid min-w-0 gap-3 text-sm" : "grid w-full max-w-sm min-w-0 gap-2 text-sm"}>
    {!embedded && <h2 className="font-medium">{t.backups}</h2>}
    {latest && <p>{t.lastBackup(dates.date(latest.day))}</p>}
    {status && !latest && !failed && <p>{t.noBackups}</p>}
    {(!status && !failed) && <p role="status">{t.loading}</p>}
    {status?.last_failure && <p role="status" className="font-medium">{t.dailyBackupFailed}</p>}
    {failed && <p role="status" className="font-medium">{t.backupListFailed}</p>}
    <p className="text-muted-foreground">{t.backupsLocal}</p>
    {latest && <ul aria-label={t.backups} className={embedded ? "divide-y rounded-xl border px-3" : "max-h-52 overflow-y-auto divide-y rounded-md border px-2"}>
      {status.backups.map(({ day, size }) => <li key={day} className="flex items-center justify-between gap-2 py-1.5">
        <span>
          <time dateTime={day}>{dates.date(day)}</time>
          <small className="ml-2 text-muted-foreground">{dates.fileSize(size)}</small>
        </span>
        <RestoreButton day={day} busy={busy} restore={restore}/>
      </li>)}
    </ul>}
  </section>;
}
