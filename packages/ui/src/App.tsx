import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HashRouter, Navigate, Route, Routes, type RouteObject } from "react-router-dom";
import { api } from "./api";
import { projectQueryKeys, subscribeToProjectChanges, subscribeToProjectJobCompletion } from "./project-queries";
import { SideNav, ToastProvider, WindowChrome } from "./components";
import { WizardDraftProvider } from "./pages/wizard-state";

const pageRoutes = Object.values(import.meta.glob<RouteObject>("./pages/*/route.tsx", { eager: true, import: "route" }));

function AppShell() {
  const queryClient = useQueryClient();
  useEffect(() => subscribeToProjectChanges(api.projects, queryClient), [queryClient]);
  useEffect(() => subscribeToProjectJobCompletion(api.jobs, queryClient), [queryClient]);
  const platform = useQuery({ queryKey: ["app", "platform"], queryFn: () => api.app.platform() });
  const projects = useQuery({ queryKey: projectQueryKeys.list, queryFn: () => api.projects.list() });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.settings.get() });
  const navProjects = projects.data?.map(({ id, name, domain, platform, storage_location, sync }) => ({
    id, name, domain, platform, storageLocation: storage_location, syncAt: sync.at, state: sync.state,
  })) ?? [];
  const runnerProject = projects.data?.find((project) => project.is_runner);
  return (
    <WindowChrome platform={platform.data ?? "win32"}>
      <div className="si-layout">
        <SideNav projects={navProjects} deviceName={settings.data?.device_name} runnerProject={runnerProject?.name} />
        <main className="si-content">
          <WizardDraftProvider>
          <Routes>
            <Route path="/schedules" element={<Navigate to="/?view=schedules" replace />} />
            {pageRoutes.map((pageRoute, index) => <Route key={pageRoute.path ?? `page-${index}`} path={pageRoute.path} element={pageRoute.element} />)}
          </Routes>
          </WizardDraftProvider>
        </main>
      </div>
    </WindowChrome>
  );
}

export default function App() {
  return (
    <HashRouter>
      <ToastProvider><AppShell /></ToastProvider>
    </HashRouter>
  );
}
