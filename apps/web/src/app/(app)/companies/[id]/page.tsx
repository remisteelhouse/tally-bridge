import { AddCompany, CompanyForm } from "@/components/companies";
import { requireUser } from "@/lib/session";
import { redirect } from "next/navigation";
export const metadata = { title: "Company" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { if ((await requireUser()).role !== "admin") redirect("/companies"); const { id } = await params; return id === "new" ? <AddCompany /> : <CompanyForm id={id} />; }
