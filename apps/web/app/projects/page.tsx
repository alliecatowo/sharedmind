import { Suspense } from "react";
import { Projects } from "@/components/projects";
import { AppShell } from "@/components/shared";
import "./projects.css";

export const metadata = { title: "Projects" };

export default function ProjectsPage() {
  return (
    <AppShell active="Projects">
      <Suspense fallback={<p role="status">Opening projects…</p>}>
        <Projects />
      </Suspense>
    </AppShell>
  );
}
