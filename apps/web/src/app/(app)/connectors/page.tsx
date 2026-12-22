import { Connectors } from "@/components/connectors";
import { requireUser } from "@/lib/session";
export const metadata = { title: "Connectors" };
export default async function Page() { return <Connectors admin={(await requireUser()).role === "admin"} />; }
