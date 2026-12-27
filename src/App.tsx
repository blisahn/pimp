import { useState } from "react";
import { CalendarDays, Columns3, Files, Layers, LayoutDashboard } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { Provider, useApp } from "@/lib/state";
import type { Id } from "@/lib/model";
import { Home } from "@/screens/home/Home";
import { Detail } from "@/screens/detail/Detail";

const pages = [
  ["Genel durum", LayoutDashboard], ["Pano", Columns3],
  ["Takvim", CalendarDays], ["Ortak belgeler", Files],
] as const;

function Shell() {
  const { snapshot } = useApp();
  const [page, setPage] = useState<string>("Genel durum");
  const [id, setId] = useState<Id | null>(null);
  const project = snapshot.projects.find(p => p.id === id);
  return <div className="shell">
    <aside>
      <div className="brand"><span><Layers size={21}/></span>Projelerim</div>
      <nav aria-label="Ana menü">
        {pages.map(([name, Icon]) => <button key={name}
          aria-current={page === name ? "page" : undefined}
          onClick={() => { setPage(name); setId(null); }}>
          <Icon size={18}/>{name}
        </button>)}
      </nav>
    </aside>
    <main>
      <div hidden={!!project || page !== "Genel durum"}><Home open={setId}/></div>
      {project && <Detail key={project.id} project={project} back={() => setId(null)}/>}
      {page !== "Genel durum" && <div className="centered"><h1>{page}</h1>Yakında</div>}
    </main>
  </div>;
}

export default function App() {
  return <><Toaster theme="light" position="bottom-right" containerAriaLabel="Bildirimler"/>
    <Provider><Shell/></Provider></>;
}
