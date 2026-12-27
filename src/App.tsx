import { motion, MotionConfig } from "motion/react";
import { useState } from "react";
import { Columns3, Files, Layers, LayoutDashboard } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { Provider, useApp } from "@/lib/state";
import type { Id } from "@/lib/model";
import { Home } from "@/screens/home/Home";
import { Detail } from "@/screens/detail/Detail";

const pages = [
  ["Genel durum", LayoutDashboard], ["Pano", Columns3],
  ["Ortak belgeler", Files],
] as const;

const entrance = { opacity: 0, y: 8 };
const visible = { opacity: 1, y: 0 };

function Shell() {
  const { snapshot } = useApp();
  const [page, setPage] = useState<string>("Genel durum");
  const [id, setId] = useState<Id | null>(null);
  const project = snapshot.projects.find(p => p.id === id);
  const home = !project && page === "Genel durum";
  return <div className="shell">
    <aside className="rail">
      <div className="brand"><span><Layers size={21}/></span>Projelerim</div>
      <nav aria-label="Ana menü">
        {pages.map(([name, Icon]) => <button key={name}
          aria-current={page === name ? "page" : undefined}
          onClick={() => { setPage(name); setId(null); }}>
          {page === name && <motion.span layoutId="active-page" className="active-page"/>}
          <Icon size={18}/>{name}
        </button>)}
      </nav>
    </aside>
    <main>
      <motion.div hidden={!home} initial={entrance} animate={home ? visible : entrance}>
        <Home open={setId}/>
      </motion.div>
      {project && <motion.div key={project.id} initial={entrance} animate={visible}>
        <Detail project={project} back={() => setId(null)}/>
      </motion.div>}
      {page !== "Genel durum" && <motion.div key={page} initial={entrance} animate={visible} className="centered">
        <h1>{page}</h1>Yakında
      </motion.div>}
    </main>
  </div>;
}

export default function App() {
  return <MotionConfig reducedMotion="user" transition={{ duration: 0.19, ease: "easeOut" }}>
    <Toaster theme="light" position="bottom-right" containerAriaLabel="Bildirimler"/>
    <Provider><Shell/></Provider>
  </MotionConfig>;
}
