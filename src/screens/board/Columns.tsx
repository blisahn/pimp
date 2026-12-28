import { useI18n } from "@/lib/i18n";
import { createPortal } from "react-dom";
import { useRef, useState } from "react";
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDraggable, useDroppable,
  useSensor, useSensors, type CollisionDetection, type KeyboardCoordinateGetter, type Modifier,
} from "@dnd-kit/core";
import { GripVertical, Plus } from "lucide-react";
import { ColorLabel, Countdown, labelDecoration, Markers, Progress, StagePill, Status } from "@/components/common";
import { Button } from "@/components/ui/button";
import type { Area, Id, Project } from "@/lib/model";
import { projectFieldValues } from "@/lib/fields";
import { reportError, useApp, useRefreshHold } from "@/lib/state";
import { ordered, planMove } from "./moves";
import { Stages } from "./Stages";

const snapOverlay: Modifier = ({ transform }) => ({
  ...transform,
  x: Math.round(transform.x),
  y: Math.round(transform.y),
});

function CardBody({ project: p, subtitle, colorLabel }: { project: Project; subtitle?: string; colorLabel?: string }) {
  return <>
    <span className="flex items-center justify-between gap-1"><strong>{p.name}</strong><Markers project={p}/></span>
    {subtitle && <span className="project-subtitle">{subtitle}</span>}
    {colorLabel?.trim() && <span className="board-label"><ColorLabel name={colorLabel}/></span>}
    <span className="card-state"><Status health={p.health}/><Countdown project={p}/></span>
    <Progress project={p}/>
  </>;
}

function Card({ project: p, area, open, pending }: { project: Project; area: Area; pending: boolean; open: (id: Id) => void }) {
  const { t } = useI18n();
  const { loading } = useApp();
  const { colorLabel, subtitle } = projectFieldValues(area, p);
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({ id: p.id, disabled: loading || pending });
  return <button ref={setNodeRef} className="board-card" style={{ borderColor: labelDecoration(colorLabel) }}
    {...attributes} {...listeners} aria-roledescription={t.draggableProject} data-dragging={isDragging} onClick={() => { if (!isDragging) open(p.id); }}>
    <GripVertical size={14}/><CardBody project={p} subtitle={subtitle} colorLabel={colorLabel}/>
  </button>;
}

function Slot({ id }: { id: string }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return <div className="drop-slot" ref={setNodeRef} data-over={isOver}/>;
}

function target(id: string) {
  const [stage, before] = id.split(":");
  return { stage: Number(stage), before: before ? Number(before) : undefined };
}

interface Props {
  // The page title already names a single area.
  titled: boolean;
  area: Area;
  visible: Set<Id>;
  projects: Project[];
  open: (id: Id) => void;
  create: (stageId: Id) => void;
}

export function Columns({ projects, titled, area, visible, open, create }: Props) {
  const { t } = useI18n();
  const { applyLatest } = useApp();
  const [pending, setPending] = useState<Project[]>();
  const [active, setActive] = useState<Project>();
  const activeFields = active && projectFieldValues(area, active);
  useRefreshHold(active !== undefined);
  const lanes = useRef<HTMLDivElement>(null);
  const keyboard = useRef<string | undefined>(undefined);
  const lists = area.stages.map(stage => {
    const all = ordered(pending ?? projects, stage.id);
    return { stage, total: all.length, cards: all.filter(p => visible.has(p.id)) };
  });

  function slots(column: number, id: Id) {
    const { stage, cards } = lists[column]!;
    return [...cards.filter(p => p.id !== id).map(p => stage.id + ":" + p.id), stage.id + ":"];
  }
  const coordinates: KeyboardCoordinateGetter = (event, { active, context }) => {
    if (!keyboard.current || !event.code.startsWith("Arrow")) return;
    event.preventDefault();
    const column = lists.findIndex(l => l.stage.id === target(keyboard.current!).stage);
    const row = slots(column, Number(active)).indexOf(keyboard.current);
    const next = column + (event.code === "ArrowRight" ? 1 : event.code === "ArrowLeft" ? -1 : 0);
    if (!lists[next]) return;
    const options = slots(next, Number(active));
    const index = row + (event.code === "ArrowDown" ? 1 : event.code === "ArrowUp" ? -1 : 0);
    keyboard.current = options[Math.max(0, Math.min(index, options.length - 1))]!;
    const rect = context.droppableRects.get(keyboard.current);
    if (rect) return { x: rect.left, y: rect.top };
  };
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: coordinates, scrollBehavior: "instant",
      keyboardCodes: { start: ["Space"], end: ["Space", "Enter"], cancel: ["Escape", "Tab"] } }),
  );
  const collision: CollisionDetection = ({ pointerCoordinates: point, droppableRects, active }) => {
    if (keyboard.current) return [{ id: keyboard.current }];
    const bounds = lanes.current?.getBoundingClientRect();
    if (!point || !bounds || point.y < bounds.top || point.y > bounds.bottom) return [];
    let best = Infinity;
    let match: string | undefined;
    for (const [id, rect] of droppableRects) {
      if (point.x < rect.left || point.x > rect.right) continue;
      const distance = Math.abs(point.y - rect.top);
      if (distance < best) {
        best = distance;
        match = String(id);
      }
    }
    // Both gaps around the source represent its original position.
    if (match && target(match).before === active.id) {
      const column = lists.findIndex(l => l.stage.id === target(match!).stage);
      const row = lists[column]!.cards.findIndex(p => p.id === active.id);
      match = slots(column, Number(active.id))[row];
    }
    return match ? [{ id: match }] : [];
  };
  function describe(id: string, project: Id) {
    const column = lists.findIndex(l => l.stage.id === target(id).stage);
    return t.dragPosition(lists[column]!.stage.name, slots(column, project).indexOf(id) + 1);
  }
  async function drop(id: Id, over: string) {
    const { stage, before } = target(over);
    const move = planMove(projects, id, stage, before);
    const original = projects.find(p => p.id === id);
    if (original?.stage_id === stage && original.position === move.action.index) return;
    setPending(move.projects);
    await applyLatest(fresh => {
      const current = fresh.projects.filter(p => p.area_id === area.id);
      if (!current.some(p => p.id === id)
        || !fresh.areas.find(a => a.id === area.id)?.stages.some(s => s.id === stage)
        || (before !== undefined && !current.some(p => p.id === before && p.stage_id === stage))) {
        reportError({ code: "not_found" });
        return null;
      }
      return planMove(current, id, stage, before).action;
    });
    setPending(undefined);
  }
  return <>
    <div className="project-header">{titled && <h2>{area.name}</h2>}<Stages area={area}/></div>
    <DndContext sensors={sensors} collisionDetection={collision}
      accessibility={{
        screenReaderInstructions: { draggable: t.dragInstructions },
        announcements: {
          onDragStart: ({ active }) => t.dragPicked(projects.find(p => p.id === active.id)?.name),
          onDragOver: ({ active, over }) => over ? describe(String(over.id), Number(active.id)) : t.outsideColumn,
          onDragEnd: ({ active, over }) => over ? t.dragDropped(describe(String(over.id), Number(active.id))) : t.dragCancelled,
          onDragCancel: () => t.dragCancelled,
        },
      }}
      onDragStart={e => {
        const column = lists.findIndex(l => l.cards.some(p => p.id === e.active.id));
        const row = lists[column]!.cards.findIndex(p => p.id === e.active.id);
        setActive(lists[column]!.cards[row]);
        keyboard.current = e.activatorEvent.type === "keydown" ? slots(column, Number(e.active.id))[row] : undefined;
      }}
      onDragCancel={() => { keyboard.current = undefined; setActive(undefined); }}
      onDragEnd={e => {
        const over = keyboard.current ?? e.over?.id;
        keyboard.current = undefined;
        setActive(undefined);
        if (over) void drop(Number(e.active.id), String(over));
      }}>
      <div className="lanes" ref={lanes}>
        {lists.map(({ stage, total, cards }) => <section className="lane" key={stage.id} aria-label={stage.name}>
          <header><StagePill stages={area.stages} id={stage.id}/>
            {cards.length === total ? total : <span aria-label={t.shownOfTotal(cards.length, total)}>{cards.length} / {total}</span>}
            <Button className="ml-auto" size="icon" variant="ghost" aria-label={t.addProjectToStage(stage.name)}
              onClick={() => create(stage.id)}><Plus/></Button>
          </header>
          {cards.map(p => <div key={p.id}>
            <Slot id={stage.id + ":" + p.id}/><Card project={p} area={area} open={open} pending={!!pending}/>
          </div>)}
          <Slot id={stage.id + ":"}/>
          {!cards.length && total > 0 && <p className="lane-hidden">{t.hiddenByFilter(total)}</p>}
        </section>)}
      </div>
      {createPortal(<DragOverlay modifiers={[snapOverlay]} dropAnimation={null}>{active && <div className="board-card lifted" style={{ borderColor: labelDecoration(activeFields?.colorLabel) }}>
        <CardBody project={active} subtitle={activeFields?.subtitle} colorLabel={activeFields?.colorLabel}/>
      </div>}</DragOverlay>, document.body)}
    </DndContext>
  </>;
}
