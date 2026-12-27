import { Checkbox } from "@/components/ui/checkbox";
import { SelectField } from "@/components/forms/SelectField";
import { useState } from "react";
import { CalendarDays, Columns3 } from "lucide-react";
import { motion } from "motion/react";
import type { Id } from "@/lib/model";
import { useApp } from "@/lib/state";
import { Calendar } from "./Calendar";
import { Columns } from "./Columns";
import "./board.css";

export function Board({ open }: { open: (id: Id) => void }) {
  const { snapshot } = useApp();
  const [columns, setColumns] = useState(false);
  const [areaId, setArea] = useState<Id>();
  const [hide, setHide] = useState(false);
  const selected = snapshot.areas.find(a => a.id === areaId);
  const area = selected ?? snapshot.areas[0];
  if (!area) return <p>Başlamak için Genel durum ekranından bir alan oluştur.</p>;
  const filter = columns ? area.id : selected?.id;
  const projects = snapshot.projects.filter(p => (!filter || p.area_id === filter) && (!hide || p.health !== "done"));
  return <div className="board">
    <header className="page-header">
      <h1>Pano</h1>
      <div className="board-tabs" role="tablist" aria-label="Pano görünümü">
        {["Takvim", "Sütunlar"].map((name, i) => <button key={name} role="tab" id={name}
          aria-controls={name + "-panel"} aria-selected={columns === !!i} tabIndex={columns === !!i ? 0 : -1}
          onClick={() => setColumns(!!i)} onKeyDown={e => {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
              e.preventDefault();
              const next = e.key === "Home" ? false : e.key === "End" ? true : !columns;
              setColumns(next);
              document.getElementById(next ? "Sütunlar" : "Takvim")?.focus();
            }
          }}>{i ? <Columns3 size={16}/> : <CalendarDays size={16}/>}{name}</button>)}
      </div>
      {snapshot.areas.length > 1 && <SelectField label="Pano alanı" hideLabel value={filter == null ? "all" : String(filter)}
        onValueChange={value => setArea(value === "all" ? undefined : Number(value))}
        options={[
          ...(columns ? [] : [{ value: "all", label: "Tüm alanlar" }]),
          ...snapshot.areas.map(a => ({ value: String(a.id), label: a.name })),
        ]}/>}
      <label className="ml-auto flex items-center gap-2 text-sm">
        <Checkbox checked={hide} onCheckedChange={checked => setHide(checked === true)}/>Tamamlananları gizle
      </label>
    </header>
    <motion.div hidden={columns} role="tabpanel" id="Takvim-panel" aria-labelledby="Takvim" animate={{ opacity: columns ? 0 : 1 }}>
      <Calendar projects={projects} open={open}/>
    </motion.div>
    <motion.div hidden={!columns} role="tabpanel" id="Sütunlar-panel" aria-labelledby="Sütunlar" animate={{ opacity: columns ? 1 : 0 }}>
      <Columns key={area.id} area={area} projects={snapshot.projects.filter(p => p.area_id === area.id)} hide={hide} open={open}/>
    </motion.div>
  </div>;
}
