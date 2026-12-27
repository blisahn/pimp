import { useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { Editor } from "@/components/forms/Forms";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import type { Area, Field } from "@/lib/model";
import { useApp } from "@/lib/state";

function DeleteField({ field }: { field: Field }) {
  const { snapshot, apply, loading } = useApp();
  const [open, setOpen] = useState(false);
  const count = snapshot.projects.filter(p => p.values.some(v => v.field_id === field.id)).length;
  const remove = () => apply({ type: "delete_field", id: field.id });
  const button = (onClick?: () => void) => <Button variant="ghost" size="icon" disabled={loading}
    aria-label={field.name + " sil"} onClick={onClick}><Trash2/></Button>;
  if (!count) return button(() => { void remove(); });
  return <AlertDialog open={open} onOpenChange={setOpen}>
    <AlertDialogTrigger asChild>{button()}</AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>“{field.name}” silinsin mi?</AlertDialogTitle>
        <AlertDialogDescription>Bu bilgi alanı silinirse {count} proje bu alandaki değerini kaybedecek.</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={loading}>Vazgeç</AlertDialogCancel>
        <Button variant="destructive" disabled={loading} onClick={async () => {
          if (await remove() !== undefined) setOpen(false);
        }}>Sil</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

export function Fields({ area }: { area: Area }) {
  const { apply, loading } = useApp();
  const [edit, setEdit] = useState<Field | null>();
  function move(index: number, offset: number) {
    const ids = area.fields.map(field => field.id);
    ids.splice(index + offset, 0, ...ids.splice(index, 1));
    void apply({ type: "reorder_fields", area_id: area.id, field_ids: ids });
  }
  return <div className="grid gap-2">
    {area.fields.map((field, index) => <div key={field.id} className="flex items-center gap-1">
      <div className="min-w-0 flex-1 break-words">{field.name}
        {field.colored && <small className="block text-muted-foreground">Renkli etiket</small>}
      </div>
      <Button variant="ghost" size="icon" disabled={loading || index === 0}
        aria-label={field.name + " yukarı taşı"} onClick={() => move(index, -1)}><ArrowUp/></Button>
      <Button variant="ghost" size="icon" disabled={loading || index === area.fields.length - 1}
        aria-label={field.name + " aşağı taşı"} onClick={() => move(index, 1)}><ArrowDown/></Button>
      <Button variant="ghost" size="icon" disabled={loading}
        aria-label={field.name + " düzenle"} onClick={() => setEdit(field)}><Pencil/></Button>
      <DeleteField field={field}/>
    </div>)}
    <Button className="justify-self-start" variant="outline" disabled={loading} onClick={() => setEdit(null)}><Plus/>Bilgi alanı ekle</Button>
    {edit !== undefined && <Editor title={edit ? "Bilgi alanını düzenle" : "Bilgi alanı ekle"} close={() => setEdit(undefined)}
      action={data => ({ type: "save_field", id: edit?.id ?? null, area_id: area.id,
        name: String(data.get("name")).trim(), colored: data.has("colored") })}>
      <label>Bilgi alanı adı<Input name="name" required defaultValue={edit?.name}/></label>
      <label className="check"><Checkbox name="colored" defaultChecked={edit?.colored}/>Renkli etiket</label>
    </Editor>}
  </div>;
}
