'use client';

import { useState, useEffect } from "react";
import { useRouter, usePathname } from "next/navigation";
import LicenseMonitor from "./LicenseMonitor";
import LicenseActivation from "./LicenseActivation";

/**
 * Client Component to handle licensing logic
 * Prevents main layout from needing "use client"
 */
export default function LicenseClientWrapper() {
    const [showActivation, setShowActivation] = useState(false);
    const [isMandatory, setIsMandatory] = useState(false);
    const router = useRouter();
    const pathname = usePathname();

    const handleLicenseInvalid = () => {
        setIsMandatory(true);
        // If not already on the license page, redirect there instead of just showing the modal
        if (pathname !== '/license') {
            router.push('/license');
        } else {
            setShowActivation(true);
        }
    };

    const handleActivationSuccess = () => {
        setShowActivation(false);
        // Redirect back to home if we were on the license page
        if (pathname === '/license') {
            router.push('/');
        }
        // Refresh to update app state
        setTimeout(() => {
            window.location.reload();
        }, 500);
    };

    const handleCancelActivation = () => {
        if (!isMandatory) {
            setShowActivation(false);
        }
    };

    return (
        <>
            <LicenseMonitor
                onLicenseExpired={handleLicenseInvalid}
                onLicenseInvalid={handleLicenseInvalid}
            />

            {showActivation && pathname !== '/license' && (
                <LicenseActivation
                    onActivationSuccess={handleActivationSuccess}
                    onCancel={!isMandatory ? handleCancelActivation : undefined}
                />
            )}
        </>
    );
}
