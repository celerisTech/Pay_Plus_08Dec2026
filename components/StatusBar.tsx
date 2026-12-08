"use client";

import React, { useEffect, useState } from "react";

const StatusBar = () => {
    const [currentTime, setCurrentTime] = useState("");
    const [currentDate, setCurrentDate] = useState("");
    const [companyName, setCompanyName] = useState<string>("");
    const [userName, setUserName] = useState<string>("");

    // Live clock
    useEffect(() => {
        const tick = () => {
            const now = new Date();
            setCurrentTime(
                now.toLocaleTimeString("en-US", {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                    hour12: true,
                })
            );
            setCurrentDate(
                now.toLocaleDateString("en-GB", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                })
            );
        };
        tick();
        const id = setInterval(tick, 1000);
        return () => clearInterval(id);
    }, []);

    // Read company and user from localStorage
    useEffect(() => {
        const readStorage = () => {
            try {
                // Read Company Name
                const savedBiz = localStorage.getItem("selectedBusiness");
                if (savedBiz) {
                    try {
                        const parsed = JSON.parse(savedBiz) as any;
                        if (parsed.name) setCompanyName(parsed.name);
                    } catch {
                        setCompanyName(savedBiz);
                    }
                } else {
                    setCompanyName(
                        localStorage.getItem("selectedBusinessName") ||
                        localStorage.getItem("businessName") ||
                        ""
                    );
                }

                // Read User Name
                const authUser = localStorage.getItem("auth_user");
                if (authUser) {
                    try {
                        const parsed = JSON.parse(authUser) as any;
                        const name = parsed.name || parsed.username || parsed.email || "";
                        if (name) setUserName(name);
                    } catch {
                        setUserName(authUser);
                    }
                } else {
                    const rawUser = localStorage.getItem("user") || localStorage.getItem("currentUser") || "";
                    if (rawUser) {
                        try {
                            const parsed = JSON.parse(rawUser) as any;
                            const name = parsed.name || parsed.username || parsed.email || "";
                            if (name) setUserName(name);
                        } catch {
                            setUserName(rawUser);
                        }
                    }
                }
            } catch (e) {
                // localStorage not available
            }
        };

        readStorage();

        // Re-read on storage change (e.g. login/company switch)
        window.addEventListener("storage", readStorage);
        return () => window.removeEventListener("storage", readStorage);
    }, []);

    return (
        <div
            className="fixed bottom-0 left-0 right-0 z-50 flex items-center justify-between px-4"
            style={{
                height: "24px",
                background: "#ffffff",
                borderTop: "1px solid #e2e8f0",
                fontSize: "11px",
                color: "#475569",
                fontFamily: "var(--font-geist-sans), 'Segoe UI', system-ui, sans-serif",
                userSelect: "none",
                WebkitAppRegion: "no-drag",
            } as React.CSSProperties}
        >
            {/* Left: App info */}
            <div className="flex items-center gap-3">
                <span style={{ color: "#64748b", fontWeight: 600 }}>Pay+</span>
            </div>

            {/* Center: Website */}
            <div className="flex items-center gap-1.5 text-xs">
                <span style={{ color: "#94a3b8", fontWeight: 500 }}>Powered by</span>
                <a
                    href="https://celerissolutions.in/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 transition-colors"
                    style={{
                        color: "#475569",
                        textDecoration: "none",
                        fontWeight: 600,
                        cursor: "pointer",
                    }}
                    title="Visit Celeris Solutions (https://celerissolutions.in/)"
                    onMouseEnter={(e) => (e.currentTarget.style.color = "#0f172a")}
                    onMouseLeave={(e) => (e.currentTarget.style.color = "#475569")}
                >
                    <img
                        src="/logo-icon.png"
                        alt="Celeris Solutions"
                        style={{ width: "13px", height: "13px", objectFit: "contain" }}
                    />
                    <span>Celeris Solutions</span>
                </a>
            </div>

            {/* Right: User + Clock */}
            <div className="flex items-center gap-3">
                <span style={{ color: "#475569", fontVariantNumeric: "tabular-nums" }}>
                    {currentDate}
                </span>
                <span style={{ color: "#cbd5e1" }}>|</span>
                <span style={{ color: "#475569", fontVariantNumeric: "tabular-nums" }}>
                    {currentTime}
                </span>
            </div>
        </div>
    );
};

export default StatusBar;
