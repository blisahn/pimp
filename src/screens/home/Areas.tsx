import { useDiscard } from "@/components/forms/useDiscard";
import { useState } from "react";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { defaultApplicationStages } from "@/lib/areas";
import type { Action, Area, Id } from "@/lib/model";
import { useApp } from "@/lib/state";
import { Fields } from "./Fields";

function AreaNameForm({ area, close, register, guard }: { area?: Area; close: () => void } & ReturnType<typeof useDiscard>) {
  const { apply, loading } = useApp();
  const [name, setName] = useState(area?.name ?? "");
  return <form ref={register} onSubmit={async e => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    const action: Action = area
      ? { type: "rename_area", id: area.id, name: trimmed }
      : { type: "create_area", name: trimmed, stages: defaultApplicationStages };
    if (await apply(action) !== undefined) close();
  }}>
    <label>Alan adı<Input name="name" autoFocus required value={name} onChange={e => setName(e.target.value)}/></label>
    <footer>
      <Button variant="outline" type="button" disabled={loading} onClick={() => guard(close)}>Vazgeç</Button>
      <Button type="submit" disabled={loading || !name.trim()}>{area ? "Kaydet" : "Oluştur"}</Button>
    </footer>
  </form>;
}

function DeleteArea({ area, deleted }: { area: Area; deleted: (id: Id) => void }) {
  const { snapshot, loading, apply } = useApp();
  const [open, setOpen] = useState(false);
  const [confirmation, confirm] = useState("");
  const count = snapshot.projects.filter(p => p.area_id === area.id).length;
  return <AlertDialog open={open} onOpenChange={next => {
    if (loading) return;
    setOpen(next);
    if (!next) confirm("");
  }}>
    <AlertDialogTrigger asChild>
      <Button variant="ghost" aria-label={area.name + " alanını sil"} disabled={loading}>Sil</Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>“{area.name}” alanı silinsin mi?</AlertDialogTitle>
        <AlertDialogDescription>
          Bu alanla birlikte {count} proje silinecek. Yalnızca bu projelere bağlı görevler de silinecek.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <label className="grid gap-2 text-sm">Onaylamak için “{area.name}” yaz
        <Input value={confirmation} onChange={e => confirm(e.target.value)}/>
      </label>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={loading}>Vazgeç</AlertDialogCancel>
        <Button variant="destructive" disabled={loading || confirmation !== area.name} onClick={async () => {
          if (await apply({ type: "delete_area", id: area.id }) !== undefined) deleted(area.id);
        }}>Alanı sil</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

export function Areas({ deleted }: { deleted: (id: Id) => void }) {
  const { snapshot, loading } = useApp();
  const [open, setOpen] = useState(false);
  const discard = useDiscard();
  const [editing, edit] = useState<Id | null>();
  const [fieldsOf, setFieldsOf] = useState<Id>();
  function close() {
    setOpen(false);
    edit(undefined);
    setFieldsOf(undefined);
  }
  return <Dialog open={open} onOpenChange={next => {
    if (loading) return;
    if (next) setOpen(true);
    else discard.guard(close);
  }}>
    <DialogTrigger asChild>
      <Button variant="ghost" size="icon" aria-label="Alanları yönet" title="Alanları yönet"><Settings2/></Button>
    </DialogTrigger>
    <DialogContent className="editor" aria-describedby={undefined} showCloseButton={false}>
      <DialogTitle>Alanları yönet</DialogTitle>
      <ul>
        {snapshot.areas.map(area => <li key={area.id} className="item flex-wrap">
          <strong className="mr-auto break-all">{area.name}</strong>
          <Button variant="ghost" aria-label={area.name + " alanının adını değiştir"} disabled={loading}
            onClick={() => discard.guard(() => edit(area.id))}>Adını değiştir</Button>
          <Button variant="ghost" aria-label={area.name + " bilgileri"} aria-expanded={fieldsOf === area.id}
            disabled={loading} onClick={() => setFieldsOf(fieldsOf === area.id ? undefined : area.id)}>Bilgiler</Button>
          <DeleteArea area={area} deleted={id => {
            if (editing === id) edit(undefined);
            if (fieldsOf === id) setFieldsOf(undefined);
            deleted(id);
          }}/>
          {editing === area.id && <div className="w-full">
            <AreaNameForm {...discard} area={area} close={() => edit(undefined)}/>
          </div>}
          {fieldsOf === area.id && <div className="w-full"><Fields area={area}/></div>}
        </li>)}
      </ul>
      {editing === null ? <AreaNameForm {...discard} close={() => edit(undefined)}/> :
        <Button variant="outline" className="justify-self-start" disabled={loading} onClick={() => discard.guard(() => edit(null))}>Yeni alan</Button>}
      <Button variant="ghost" className="justify-self-end" disabled={loading} onClick={() => discard.guard(close)}>Kapat</Button>
      {discard.confirmation}
    </DialogContent>
  </Dialog>;
}
