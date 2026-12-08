import { useContext, useEffect } from "react";
import { UNSAFE_NavigationContext } from "react-router-dom";

// 当前应用使用声明式 HashRouter，不能使用仅支持 Data Router 的 useBlocker。
export function useUnsavedChanges(dirty: boolean) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  useEffect(() => {
    if (!dirty) return;
    const confirm = () => window.confirm("有未保存的修改，确定放弃并离开吗？");
    let approvedPop = false;
    const { push, replace, go } = navigator;
    navigator.push = (...args) => { if (confirm()) push.apply(navigator, args); };
    navigator.replace = (...args) => { if (confirm()) replace.apply(navigator, args); };
    navigator.go = (...args) => { if (confirm()) { approvedPop = true; go.apply(navigator, args); } };
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const tabClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest('button[role="tab"], nav button[aria-controls]') : null;
      if (target?.closest('[role="tablist"][aria-label="项目页面"]')) return;
      if (target && target.getAttribute("aria-selected") !== "true" && target.getAttribute("aria-current") !== "location" && !confirm()) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    };
    const tabKey = (event: KeyboardEvent) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) && event.target instanceof Element
        && event.target.matches('button[role="tab"]') && !event.target.closest('[role="tablist"][aria-label="项目页面"]') && !confirm()) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    };
    let index = window.history.state?.idx as number | undefined;
    let restoring = false;
    const pop = (event: PopStateEvent) => {
      const next = event.state?.idx as number | undefined;
      if (restoring) { restoring = false; event.stopImmediatePropagation(); return; }
      if (approvedPop) { approvedPop = false; index = next; return; }
      if (index !== undefined && next !== undefined && next !== index && !confirm()) {
        restoring = true;
        event.stopImmediatePropagation();
        window.history.go(index - next);
      } else index = next;
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("popstate", pop, true);
    document.addEventListener("click", tabClick, true);
    document.addEventListener("keydown", tabKey, true);
    return () => {
      navigator.push = push; navigator.replace = replace; navigator.go = go;
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("popstate", pop, true);
      document.removeEventListener("click", tabClick, true);
      document.removeEventListener("keydown", tabKey, true);
    };
  }, [dirty, navigator]);
}
