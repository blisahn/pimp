import { useCallback, useRef, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

function values(form: HTMLFormElement) {
  return JSON.stringify([...new FormData(form)]);
}

export function useDiscard() {
  const form = useRef<HTMLFormElement | null>(null);
  const initial = useRef("");
  const [pending, setPending] = useState<() => void>();

  const register = useCallback((node: HTMLFormElement | null) => {
    if (node && node !== form.current) initial.current = values(node);
    form.current = node;
  }, []);

  function guard(close: () => void) {
    if (form.current && values(form.current) !== initial.current) setPending(() => close);
    else close();
  }

  const confirmation = <AlertDialog open={!!pending} onOpenChange={open => { if (!open) setPending(undefined); }}>
    <AlertDialogContent aria-describedby={undefined} onCloseAutoFocus={event => {
      if (form.current) {
        event.preventDefault();
        form.current.querySelector<HTMLElement>('input:not([type="hidden"]), textarea')?.focus();
      }
    }}>
      <AlertDialogTitle>Yazdıkların silinsin mi?</AlertDialogTitle>
      <AlertDialogFooter>
        <AlertDialogCancel>Düzenlemeye dön</AlertDialogCancel>
        <Button variant="destructive" onClick={() => { setPending(undefined); pending?.(); }}>Sil</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;

  return { register, guard, confirmation };
}
