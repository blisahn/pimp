import { SettingsProvider, useSettings } from "@/lib/settings";
import { SettingsDialog } from "@/components/SettingsDialog";
import { motion, MotionConfig } from "motion/react";
import { useRef, useState } from "react";
import { Columns3, Files, Layers, LayoutDashboard } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { Provider, useApp } from "@/lib/state";
import type { Id } from "@/lib/model";
import { Home } from "@/screens/home/Home";
import { Board } from "@/screens/board/Board";
import { Documents } from "@/screens/documents/Documents";
import { Detail } from "@/screens/detail/Detail";

const pages = [
  ["Genel durum", LayoutDashboard], ["Pano", Columns3],
  ["Ortak belgeler", Files],
] as const;

const entrance = { opacity: 0 };
const visible = { opacity: 1 };

function Shell() {
  const { snapshot } = useApp();
  const [page, setPage] = useState<string>("Genel durum");
  const [id, setId] = useState<Id | null>(null);
  const project = snapshot.projects.find(p => p.id === id);
  const [visited, setVisited] = useState(["Genel durum"]);
  const origin = useRef<{ scroll: number; element: Element | null } | null>(null);
  function open(projectId: Id) {
    const event = document.activeElement?.closest(".event-info");
    const element = event ? document.querySelector(".month-grid [aria-expanded=true]") : document.activeElement;
    origin.current = { scroll: window.scrollY, element };
    setId(projectId);
  }
  function back() {
    setId(null);
    const previous = origin.current;
    if (previous) requestAnimationFrame(() => {
      if (previous.element instanceof HTMLElement) previous.element.focus({ preventScroll: true });
      if (window.scrollY !== previous.scroll) window.scrollTo(0, previous.scroll);
    });
  }
  return <div className="shell">
    <aside className="rail">
      <div className="brand"><span><Layers size={21}/></span>Projelerim</div>
      <nav aria-label="Ana menü">
        {pages.map(([name, Icon]) => <button key={name}
          aria-current={page === name ? "page" : undefined}
          onClick={() => { if (!visited.includes(name)) setVisited([...visited, name]); setPage(name); setId(null); }}>
          {page === name && <motion.span layoutId="active-page" className="active-page"/>}
          <Icon size={18}/>{name}
        </button>)}
      </nav>
      <SettingsDialog/>
    </aside>
    <main>
      {visited.map(name => {
        const active = !project && page === name;
        return <motion.div key={name} hidden={!active} initial={entrance} animate={active ? visible : entrance}>
          {name === "Genel durum" ? <Home open={open}/> : name === "Pano" ? <Board open={open}/> : <Documents open={open}/>}
        </motion.div>;
      })}
      {project && <motion.div key={project.id} initial={entrance} animate={visible}>
        <Detail project={project} back={back} origin={page === "Pano" ? "Panoya" : page === "Ortak belgeler" ? "Ortak belgelere" : "Genel duruma"}/>
      </motion.div>}
    </main>
  </div>;
}

function Interface() {
  const { settings } = useSettings();
  return <MotionConfig reducedMotion="user" transition={{ duration: 0.19, ease: "easeOut" }}>
    <Toaster theme={settings.theme} position="bottom-right" containerAriaLabel="Bildirimler"/>
    <Provider><Shell/></Provider>
  </MotionConfig>;
}

export default function App() {
  return <SettingsProvider><Interface/></SettingsProvider>;
}
