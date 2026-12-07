export const metadata = { title: "Create account", referrer: "no-referrer" as const };
import { AuthPage } from "@/components/auth";
export default function Page() {
  return <AuthPage register />;
}
