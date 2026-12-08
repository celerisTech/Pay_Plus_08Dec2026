import { redirect } from "next/navigation";

export default function DesignationListRedirectPage() {
    redirect("/import?module=designation");
}
