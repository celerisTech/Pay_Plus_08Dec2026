import { redirect } from "next/navigation";

export default function ShiftManagementRedirectPage() {
    redirect("/import?module=shift");
}
