import { redirect } from "next/navigation";

export default function SubdepartmentListRedirectPage() {
    redirect("/import?module=subdepartment");
}
