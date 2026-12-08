import { redirect } from "next/navigation";

export default function DepartmentListRedirectPage() {
    redirect("/import?module=department");
}
