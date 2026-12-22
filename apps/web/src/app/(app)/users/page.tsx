import { Users } from "@/components/users";
import { requireUser } from "@/lib/session";
import { redirect } from "next/navigation";
export const metadata = { title: "Users" };
export default async function Page() { const u = await requireUser(); if (u.role !== "admin") redirect("/"); return <Users me={u.id} />; }
