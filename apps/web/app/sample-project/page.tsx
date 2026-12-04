import { Header, Footer } from "@/components/shared";
import { ProjectSample } from "@/components/project-sample";

export const metadata = { title:"Try a shared project",description:"Explore a fictional project, record a decision and copy the current handoff for another assistant." };
export default function SampleProject() {
  return <><Header/><main className="project-sample wrap"><ProjectSample/></main><Footer/></>;
}
