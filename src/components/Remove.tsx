import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { notifyDeletion } from "@/lib/i18n/notifications";
import { useApp } from "@/lib/state";
import type { Action } from "@/lib/model";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

export function Remove({ name, description, action, back, expected, toasterId }: {
  name: string; description: string; action: Action; back?: () => void; expected?: number; toasterId?: string;
}) {
  const { t } = useI18n();
  const { loading, apply, undo } = useApp();
  const [open, setOpen] = useState(false);
  return <AlertDialog open={open} onOpenChange={setOpen}>
    <AlertDialogTrigger asChild>
      {back ? <Button variant="destructive"><Trash2/>{t.deleteProject}</Button> :
        <Button variant="ghost" size="icon" aria-label={t.deleteRecord(name)}><Trash2/></Button>}
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle className="[overflow-wrap:anywhere]">{t.confirmDelete(name)}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
        <Button variant="destructive" disabled={loading} onClick={async () => {
          const token = await apply(action, { expected });
          if (token !== undefined) {
            if (token !== null) notifyDeletion(name, undo({ type: "undo_delete", token }), toasterId);
            setOpen(false);
            back?.();
          }
        }}>{t.delete}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
