"use client";

import { useParams } from "next/navigation";
import UserPage from "@/app/user/page";

export default function EditUserPage() {
    const params = useParams();
    const id = params?.id ? String(params.id) : null;
    return <UserPage initialMode="form" editId={id} />;
}
