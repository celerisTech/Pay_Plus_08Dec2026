import { redirect } from "next/navigation";

export default function EmployeeListRedirectPage() {
    redirect("/import?module=employee");
}
