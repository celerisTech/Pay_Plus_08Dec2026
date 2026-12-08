"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function PermissionMasterRedirectPage() {
    const router = useRouter();

    useEffect(() => {
        router.replace("/import?module=permission");
    }, [router]);

    return null;
}
