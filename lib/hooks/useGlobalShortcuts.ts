"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export const useGlobalShortcuts = () => {
    const router = useRouter();

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // Check for Alt key combinations
            if (e.altKey && !e.ctrlKey && !e.metaKey) {
                switch (e.key.toLowerCase()) {
                    case "h": // Home
                        e.preventDefault();
                        router.push("/");
                        break;
                    case "a": // Attendance
                        e.preventDefault();
                        router.push("/attendance");
                        break;
                    case "l": // Leave
                        e.preventDefault();
                        router.push("/leavetype");
                        break;
                    case "c": // Company
                        e.preventDefault();
                        router.push("/company");
                        break;
                    case "e": // Employee
                        e.preventDefault();
                        router.push("/employee");
                        break;
                    case "s": // Shift
                        e.preventDefault();
                        router.push("/shift-management");
                        break;
                    case "p": // Payroll
                        e.preventDefault();
                        router.push("/payroll");
                        break;
                    case "d": // Driver Trips
                        e.preventDefault();
                        router.push("/driver_trips");
                        break;
                    case "r": // Rules
                        e.preventDefault();
                        router.push("/rules");
                        break;
                    default:
                        break;
                }
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [router]);
};
