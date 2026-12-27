import { useState } from "react";
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2 } from "lucide-react";
import { Editor } from "@/components/forms/Forms";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { StagePill } from "@/components/common";
import { useApp } from "@/lib/state";
import type { Area, Stage } from "@/lib/model";

export function Stages({ area }: { area: Area }) {
  const { apply, loading } = useApp();
  const [edit, setEdit] = useState<Stage | null>();
  const [remove, setRemove] = useState<Stage>();
  function move(index: number, offset: number) {
    const ids = area.stages.map(s => s.id);
    ids.splice(index + offset, 0, ...ids.splice(index, 1));
    void apply({ type: "reorder_stages", area_id: area.id, stage_ids: ids });
  }
  return <Dialog>
    <DialogTrigger asChild><Button variant="outline">Aşamaları yönet</Button></DialogTrigger>
    <DialogContent aria-describedby={undefined} className="max-h-[85vh] overflow-auto">
      <DialogTitle>Aşamaları yönet</DialogTitle>
      {area.stages.map((s, i) => <div key={s.id} className="flex items-center gap-1">
        <div className="min-w-0 flex-1"><StagePill stages={area.stages} id={s.id}/>{s.closed && " Kapalı"}</div>
        <Button variant="ghost" size="icon" disabled={loading || !i} aria-label={s.name + " sola taşı"} onClick={() => move(i, -1)}><ArrowLeft/></Button>
        <Button variant="ghost" size="icon" disabled={loading || i === area.stages.length - 1} aria-label={s.name + " sağa taşı"} onClick={() => move(i, 1)}><ArrowRight/></Button>
        <Button variant="ghost" size="icon" aria-label={s.name + " düzenle"} onClick={() => setEdit(s)}><Pencil/></Button>
        <Button variant="ghost" size="icon" aria-label={s.name + " sil"} onClick={() => setRemove(s)}><Trash2/></Button>
      </div>)}
      <Button onClick={() => setEdit(null)}><Plus/>Aşama ekle</Button>
      {edit !== undefined && <Editor title={edit ? "Aşamayı düzenle" : "Aşama ekle"} close={() => setEdit(undefined)}
        action={data => ({ type: "save_stage", id: edit?.id ?? null, area_id: area.id,
          name: String(data.get("name")).trim(), closed: data.has("closed") })}>
        <label>Aşama adı<Input name="name" required defaultValue={edit?.name}/></label>
        <label className="check"><Checkbox name="closed" defaultChecked={edit?.closed}/>Kapalı aşama</label>
        <p>Kapalı aşamadaki projeler, açık görevleri olsa bile tamamlanmış sayılır.</p>
      </Editor>}
      {remove && <Dialog open onOpenChange={() => setRemove(undefined)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>“{remove.name}” silinsin mi?</DialogTitle>
          <Button variant="outline" onClick={() => setRemove(undefined)}>Vazgeç</Button>
          <Button variant="destructive" disabled={loading} onClick={async () => {
            await apply({ type: "delete_stage", id: remove.id });
            setRemove(undefined);
          }}>Sil</Button>
        </DialogContent>
      </Dialog>}
    </DialogContent>
  </Dialog>;
}
