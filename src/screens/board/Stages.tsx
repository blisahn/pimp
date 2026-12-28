import { useI18n } from "@/lib/i18n";
import { useState } from "react";
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2 } from "lucide-react";
import { NameAndFlagForm } from "@/components/forms/Forms";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { StagePill } from "@/components/common";
import { useApp } from "@/lib/state";
import type { Area, Stage } from "@/lib/model";

export function Stages({ area }: { area: Area }) {
  const { t } = useI18n();
  const { apply, applyLatest, loading } = useApp();
  const [edit, setEdit] = useState<Stage | null>();
  const [remove, setRemove] = useState<Stage>();
  function move(index: number, offset: number) {
    const stage = area.stages[index]!.id;
    void applyLatest(fresh => {
      const ids = fresh.areas.find(a => a.id === area.id)?.stages.map(s => s.id);
      const from = ids?.indexOf(stage) ?? -1;
      const to = from + offset;
      if (!ids || from < 0 || to < 0 || to >= ids.length) return null;
      ids.splice(to, 0, ...ids.splice(from, 1));
      return { type: "reorder_stages", area_id: area.id, stage_ids: ids };
    });
  }
  return <Dialog>
    <DialogTrigger asChild><Button variant="outline">{t.manageStages}</Button></DialogTrigger>
    <DialogContent aria-describedby={undefined} className="max-h-[85vh] overflow-auto">
      <DialogTitle>{t.manageStages}</DialogTitle>
      {area.stages.map((s, i) => <div key={s.id} className="flex items-center gap-1">
        <div className="min-w-0 flex-1"><StagePill stages={area.stages} id={s.id}/>{s.closed && t.closedBadge}</div>
        <Button variant="ghost" size="icon" disabled={loading || !i} aria-label={t.moveLeft(s.name)} onClick={() => move(i, -1)}><ArrowLeft/></Button>
        <Button variant="ghost" size="icon" disabled={loading || i === area.stages.length - 1} aria-label={t.moveRight(s.name)} onClick={() => move(i, 1)}><ArrowRight/></Button>
        <Button variant="ghost" size="icon" aria-label={t.editNamed(s.name)} onClick={() => setEdit(s)}><Pencil/></Button>
        <Button variant="ghost" size="icon" aria-label={t.deleteNamed(s.name)} onClick={() => setRemove(s)}><Trash2/></Button>
      </div>)}
      <Button onClick={() => setEdit(null)}><Plus/>{t.addStage}</Button>
      {edit !== undefined && <NameAndFlagForm title={edit ? t.editStage : t.addStage} close={() => setEdit(undefined)}
        nameLabel={t.stageName} flagLabel={t.closedStage} initial={edit ? { name: edit.name, flag: edit.closed } : undefined}
        fresh={fresh => {
          const stage = fresh.areas.find(a => a.id === area.id)?.stages.find(s => s.id === edit?.id);
          return stage ? { name: stage.name, flag: stage.closed } : null;
        }}
        save={(name, closed) => ({ type: "save_stage", id: edit?.id ?? null, area_id: area.id, name, closed })}>
        <p>{t.closedStageHelp}</p>
      </NameAndFlagForm>}
      {remove && <Dialog open onOpenChange={() => setRemove(undefined)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>{t.confirmDelete(remove.name)}</DialogTitle>
          <Button variant="outline" onClick={() => setRemove(undefined)}>{t.cancel}</Button>
          <Button variant="destructive" disabled={loading} onClick={async () => {
            await apply({ type: "delete_stage", id: remove.id });
            setRemove(undefined);
          }}>{t.delete}</Button>
        </DialogContent>
      </Dialog>}
    </DialogContent>
  </Dialog>;
}
