import { Nav } from "@/components/nav";
import { requireUser } from "@/lib/session";
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const u = await requireUser();
  return <><Nav name={u.name} role={u.role} /><main className="mx-auto max-w-[1500px] px-4 py-6">{children}</main></>;
}
