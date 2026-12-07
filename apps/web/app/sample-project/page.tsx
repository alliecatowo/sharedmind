import { Header, Footer } from "@/components/shared";
import { ProjectSample } from "@/components/project-sample";

export const metadata = { title:"Try a shared project",description:"Revise a project decision, follow its source and try a reader key in a fictional shared workspace." };
export default function SampleProject() {
  return <><Header/><main className="project-sample wrap"><ProjectSample/></main><Footer/></>;
}
