import { CompanyList } from "@/components/companies";
import { requireUser } from "@/lib/session";
export const metadata = { title: "Companies" };
export default async function Page() { const u = await requireUser(); return <CompanyList admin={u.role === "admin"} canEdit={u.role !== "viewer"} />; }
