import { RailHint } from "@/components/RailHint";
import { useI18n } from "@/lib/i18n";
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
import { areaStages } from "@/lib/areas";
import type { Action, Area, Id } from "@/lib/model";
import { useApp } from "@/lib/state";
import { Fields } from "./Fields";

export function AreaNameForm({ area, close, start, register, guard }: {
  area?: Area; close?: () => void; start?: (id: Id) => void;
} & ReturnType<typeof useDiscard>) {
  const { t } = useI18n();
  const { apply, loading } = useApp();
  const [nameDraft, setName] = useState<string>();
  const name = nameDraft ?? area?.name ?? (start ? t.defaultArea : "");
  const [application, choose] = useState(!!start);
  return <form className={start ? "grid w-full max-w-sm gap-3" : undefined} ref={register} onSubmit={async e => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    const action: Action = area
      ? { type: "rename_area", id: area.id, name: trimmed }
      : { type: "create_area", name: trimmed, stages: areaStages(t, application) };
    const id = await apply(action);
    if (id != null) start?.(id);
    if (id !== undefined) close?.();
  }}>
    <label>{t.areaName}<Input readOnly={loading} name="name" autoFocus required value={name} onChange={e => setName(e.target.value)}/></label>
    {!area && <fieldset disabled={loading} className="flex gap-4">
      <legend>{t.stages}</legend>
      <label className="check"><input type="radio" name="template" value="application" checked={application} onChange={() => choose(true)}/> {t.application}</label>
      <label className="check"><input type="radio" name="template" value="general" checked={!application} onChange={() => choose(false)}/> {t.general}</label>
    </fieldset>}
    <footer className={start ? "text-center" : undefined}>
      {close && <Button variant="outline" type="button" disabled={loading} onClick={() => guard(close)}>{t.cancel}</Button>}
      <Button type="submit" className="max-w-full" disabled={loading || !name.trim()}>
        <span className="truncate">{area ? t.save : start && name.trim() ? t.createNamedArea(name.trim()) : t.create}</span>
      </Button>
    </footer>
  </form>;
}

function DeleteArea({ area, deleted }: { area: Area; deleted: (id: Id) => void }) {
  const { t } = useI18n();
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
      <Button variant="ghost" aria-label={t.deleteNamedArea(area.name)} disabled={loading}>{t.delete}</Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t.confirmDeleteArea(area.name)}</AlertDialogTitle>
        <AlertDialogDescription>
          {t.deleteAreaHelp(count)}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <label className="grid gap-2 text-sm">{t.confirmAreaName(area.name)}
        <Input readOnly={loading} value={confirmation} onChange={e => confirm(e.target.value)}/>
      </label>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={loading}>{t.cancel}</AlertDialogCancel>
        <Button variant="destructive" disabled={loading || confirmation !== area.name} onClick={async () => {
          if (await apply({ type: "delete_area", id: area.id }) !== undefined) deleted(area.id);
        }}>{t.deleteArea}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

export function Areas({ deleted }: { deleted: (id: Id) => void }) {
  const { t } = useI18n();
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
    <RailHint label={t.manageAreas}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t.manageAreas}><Settings2/></Button>
      </DialogTrigger>
    </RailHint>
    <DialogContent className="editor" aria-describedby={undefined} showCloseButton={false}>
      <DialogTitle>{t.manageAreas}</DialogTitle>
      <ul>
        {snapshot.areas.map(area => <li key={area.id} className="item flex-wrap">
          <strong className="mr-auto break-all">{area.name}</strong>
          <Button variant="ghost" aria-label={t.renameArea(area.name)} disabled={loading}
            onClick={() => discard.guard(() => edit(area.id))}>{t.rename}</Button>
          <Button variant="ghost" aria-label={t.areaFields(area.name)} aria-expanded={fieldsOf === area.id}
            disabled={loading} onClick={() => setFieldsOf(fieldsOf === area.id ? undefined : area.id)}>{t.fields}</Button>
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
        <Button variant="outline" className="justify-self-start" disabled={loading} onClick={() => discard.guard(() => edit(null))}>{t.newArea}</Button>}
      <Button variant="ghost" className="justify-self-end" disabled={loading} onClick={() => discard.guard(close)}>{t.close}</Button>
      {discard.confirmation}
    </DialogContent>
  </Dialog>;
}
