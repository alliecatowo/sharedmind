import { Suspense } from "react";
import { ProjectInvitationRoute } from "@/components/project-invitation-route";
import "./projects.css";

export const metadata = { title: "Projects" };

export default function ProjectsPage() {
  return (
    <Suspense fallback={<p role="status">Opening projects…</p>}>
      <ProjectInvitationRoute />
    </Suspense>
  );
}
