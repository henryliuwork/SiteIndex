import { useContext, useEffect, useRef, useState } from "react";
import { UNSAFE_NavigationContext } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "../../components";

export interface SettingsEditor {
  save: () => Promise<boolean>;
  discard: () => void;
}

export function useSettingsNavigation(dirty: boolean, editor: SettingsEditor) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const latest = useRef(editor);
  latest.current = editor;
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [saving, setSaving] = useState(false);
  const request = (action: () => void) => {
    if (dirty) setPending(() => action);
    else action();
  };
  useEffect(() => {
    if (!dirty) return;
    const { push, replace, go } = navigator;
    navigator.push = (...args) => setPending(() => () => push.apply(navigator, args));
    navigator.replace = (...args) => setPending(() => () => replace.apply(navigator, args));
    navigator.go = (...args) => setPending(() => () => go.apply(navigator, args));
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    // Restore browser back/forward before offering the same three choices.
    const index = window.history.state?.idx as number | undefined;
    let restoring = false;
    const pop = (event: PopStateEvent) => {
      if (restoring) { restoring = false; event.stopImmediatePropagation(); return; }
      const next = event.state?.idx as number | undefined;
      if (index === undefined || next === undefined || index === next) return;
      event.stopImmediatePropagation();
      restoring = true;
      window.history.go(index - next);
      setPending(() => () => window.history.go(next - index));
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("popstate", pop, true);
    return () => {
      navigator.push = push; navigator.replace = replace; navigator.go = go;
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("popstate", pop, true);
    };
  }, [dirty, navigator]);
  const finish = async (save: boolean) => {
    if (saving) return;
    setSaving(true);
    try {
      if (save && !await latest.current.save()) return;
      if (!save) latest.current.discard();
      const action = pending;
      setPending(null);
      // Allow the dirty-state effect to release the navigation guard first.
      window.setTimeout(() => action?.(), 0);
    } finally { setSaving(false); }
  };
  const dialog = <Dialog.Root open={Boolean(pending)} onOpenChange={(open) => { if (!open && !saving) setPending(null); }}>
    <Dialog.Portal><Dialog.Overlay className="si-config-json-overlay" /><Dialog.Content className="si-config-json-dialog">
      <Dialog.Title className="si-dialog-title">有未保存的修改</Dialog.Title>
      <Dialog.Description className="si-config-json-description">保存修改后离开，或放弃修改。</Dialog.Description>
      <div className="si-config-json-actions">
        <Button disabled={saving} onClick={() => setPending(null)}>继续编辑</Button>
        <Button disabled={saving} onClick={() => void finish(false)}>放弃修改</Button>
        <Button variant="primary" disabled={saving} onClick={() => void finish(true)}>{saving ? "保存中…" : "保存并离开"}</Button>
      </div>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
  return { request, dialog };
}
