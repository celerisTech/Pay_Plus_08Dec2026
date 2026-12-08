import { redirect } from "next/navigation";

export default function LeaveTypeListRedirectPage() {
    redirect("/import?module=leavetype");
}
