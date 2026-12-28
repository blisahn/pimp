import { useI18n } from "@/lib/i18n";
import { useState } from "react";
import {
  closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type Modifier,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Pencil, Plus, Trash2 } from "lucide-react";
import { NameAndFlagForm } from "@/components/forms/Forms";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { reportError, useApp, useRefreshHold } from "@/lib/state";
import type { Area, Id, Stage } from "@/lib/model";
import "./stages.css";

// Rows only move up and down, and stay on whole pixels.
const vertical: Modifier = ({ transform }) => ({ ...transform, x: 0, y: Math.round(transform.y) });

interface RowActions {
  edit: (stage: Stage) => void;
  remove: (stage: Stage) => void;
}

function Row({ stage, index, count, edit, remove }: RowActions & { stage: Stage; index: number; count: number }) {
  const { t } = useI18n();
  const { loading } = useApp();
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } =
    useSortable({ id: stage.id, disabled: loading || undefined, attributes: { roleDescription: t.draggableStage } });
  return <li ref={setNodeRef} className="stage-row" data-stage={stage.id} data-dragging={isDragging}
    style={{ transform: CSS.Translate.toString(transform), transition }}>
    <button type="button" ref={setActivatorNodeRef} className="stage-handle" {...attributes} {...listeners}
      aria-label={t.dragStage(stage.name)}><GripVertical size={16}/></button>
    <span className="stage stage-dot" data-tone={index % 6} aria-hidden="true"/>
    <span className="stage-name">
      <span className="truncate" title={stage.name}>{stage.name}</span>
      {stage.closed && <Badge variant="outline">{t.closedBadge}</Badge>}
    </span>
    <span className="stage-count">{t.projectCount(count)}</span>
    <Button variant="ghost" size="icon-sm" aria-label={t.editNamed(stage.name)} onClick={() => edit(stage)}><Pencil/></Button>
    <Button variant="ghost" size="icon-sm" aria-label={t.deleteNamed(stage.name)} onClick={() => remove(stage)}><Trash2/></Button>
  </li>;
}

// Mounted with the window, so closing it mid-drag also releases the refresh hold.
function StageList({ area, ...actions }: RowActions & { area: Area }) {
  const { t } = useI18n();
  const { snapshot, applyLatest } = useApp();
  const [pending, setPending] = useState<Id[]>();
  const [dragging, setDragging] = useState(false);
  useRefreshHold(dragging);
  const rank = (stage: Stage) => {
    const index = pending?.indexOf(stage.id) ?? -1;
    return index < 0 ? Infinity : index;
  };
  const stages = pending ? [...area.stages].sort((a, b) => rank(a) - rank(b)) : area.stages;
  const ids = stages.map(s => s.id);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, scrollBehavior: "instant",
      keyboardCodes: { start: ["Space"], end: ["Space", "Enter"], cancel: ["Escape", "Tab"] } }),
  );
  const name = (id: Id) => stages.find(s => s.id === id)?.name ?? "";
  const describe = (id: Id, over: Id) => t.dragPosition(name(id), ids.indexOf(over) + 1);
  async function drop(id: Id, over: Id) {
    if (id === over) return;
    const moved = (list: Id[]) => arrayMove(list, list.indexOf(id), list.indexOf(over));
    setPending(moved(ids));
    await applyLatest(fresh => {
      const current = fresh.areas.find(a => a.id === area.id)?.stages.map(s => s.id);
      if (!current?.includes(id) || !current.includes(over)) {
        reportError({ code: "not_found" });
        return null;
      }
      return { type: "reorder_stages", area_id: area.id, stage_ids: moved(current) };
    });
    setPending(undefined);
  }
  return <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[vertical]}
    accessibility={{
      screenReaderInstructions: { draggable: t.stageDragInstructions },
      announcements: {
        onDragStart: ({ active }) => t.dragPicked(name(Number(active.id))),
        onDragOver: ({ active, over }) => over ? describe(Number(active.id), Number(over.id)) : undefined,
        onDragEnd: ({ active, over }) => over
          ? t.dragDropped(describe(Number(active.id), Number(over.id))) : t.dragCancelled,
        onDragCancel: () => t.dragCancelled,
      },
    }}
    onDragStart={() => setDragging(true)}
    onDragCancel={() => setDragging(false)}
    onDragEnd={({ active, over }) => {
      setDragging(false);
      if (over) void drop(Number(active.id), Number(over.id));
    }}>
    <SortableContext disabled={!!pending} items={ids} strategy={verticalListSortingStrategy}>
      <ul className="stage-list" aria-label={t.manageStages}>
        {stages.map((stage, index) => <Row key={stage.id} stage={stage} index={index}
          count={snapshot.projects.filter(p => p.stage_id === stage.id).length} {...actions}/>)}
      </ul>
    </SortableContext>
  </DndContext>;
}

export function Stages({ area }: { area: Area }) {
  const { t } = useI18n();
  const { snapshot, apply, loading } = useApp();
  const [edit, setEdit] = useState<Stage | null>();
  const [remove, setRemove] = useState<Stage>();
  const used = remove ? snapshot.projects.filter(p => p.stage_id === remove.id).length : 0;
  return <Dialog>
    <DialogTrigger asChild><Button variant="outline">{t.manageStages}</Button></DialogTrigger>
    <DialogContent className="stage-window" onEscapeKeyDown={event => {
      // Escape cancels a drag first; the window stays open.
      if (document.querySelector(".stage-row[data-dragging=true]")) event.preventDefault();
    }}>
      <div className="grid gap-2 pr-8">
        <DialogTitle>{t.manageStages}</DialogTitle>
        <DialogDescription>{t.stagesHelp}</DialogDescription>
      </div>
      <div className="stage-scroll">
        <StageList area={area} edit={setEdit} remove={setRemove}/>
        <Button variant="outline" className="h-10 w-full" onClick={() => setEdit(null)}><Plus/>{t.addStage}</Button>
      </div>
      {edit !== undefined && <NameAndFlagForm title={edit ? t.editStage : t.addStage} close={() => setEdit(undefined)}
        nameLabel={t.stageName} flagLabel={t.closedStage} initial={edit ? { name: edit.name, flag: edit.closed } : undefined}
        fresh={fresh => {
          const stage = fresh.areas.find(a => a.id === area.id)?.stages.find(s => s.id === edit?.id);
          return stage ? { name: stage.name, flag: stage.closed } : null;
        }}
        save={(name, closed) => ({ type: "save_stage", id: edit?.id ?? null, area_id: area.id, name, closed })}>
        <p className="text-muted-foreground">{t.closedStageHelp}</p>
      </NameAndFlagForm>}
      {remove && <Dialog open onOpenChange={() => setRemove(undefined)}>
        <DialogContent showCloseButton={false} className="stage-confirm">
          <DialogTitle className="leading-snug [overflow-wrap:anywhere]">{t.confirmDelete(remove.name)}</DialogTitle>
          <DialogDescription>
            {used ? t.stageHasProjects(used) : area.stages.length === 1 ? t.lastStageHelp : t.deleteStageHelp}
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRemove(undefined)}>{t.cancel}</Button>
            <Button variant="destructive" disabled={loading} onClick={async () => {
              await apply({ type: "delete_stage", id: remove.id });
              setRemove(undefined);
            }}>{t.delete}</Button>
          </div>
        </DialogContent>
      </Dialog>}
    </DialogContent>
  </Dialog>;
}
