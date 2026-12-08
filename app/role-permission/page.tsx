"use client";

import React, { Component, ReactNode, ErrorInfo } from "react";
import RoleManagementSection from "@/components/RoleManagementSection";
import { usePermissions } from "@/lib/auth/PermissionsContext";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class RoleErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("RoleErrorBoundary caught error:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="p-8 bg-red-50 border border-red-200 rounded-2xl text-center">
          <h2 className="text-xl font-bold text-red-700 mb-2">Unable to display Role Management</h2>
          <p className="text-sm text-red-600 mb-4">{this.state.error?.message || "An unexpected error occurred."}</p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, error: null })}
            className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg text-sm"
          >
            Retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function RolePermissionPage() {
  const { hasPermission, loading } = usePermissions();

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[40vh] w-full bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
        <div className="w-8 h-8 border-3 border-gray-200 border-t-gray-800 rounded-full animate-spin"></div>
        <p className="mt-2 text-xs font-medium text-gray-600 animate-pulse">Loading permissions...</p>
      </div>
    );
  }

  if (!hasPermission('ROLE_PERMISSION', 'view')) {
    return (
      <div className="min-h-full p-6 flex items-center justify-center bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
        <div className="max-w-md w-full bg-white p-6 rounded-xl border border-gray-300 shadow-sm text-center">
          <h2 className="text-lg font-bold text-gray-900 mb-1">Access Denied</h2>
          <p className="text-sm text-gray-600">You don&apos;t have permission to view Role &amp; Permissions.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 w-full pb-28 bg-white [&_*]:![font-family:'Times_New_Roman',Times,serif]" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
      <div className="mb-6">
        <h1 className="text-3xl font-extrabold text-gray-900">Role & Permissions</h1>
        <p className="text-base text-gray-600 mt-1">
          Configure module access for different user roles.
        </p>
      </div>

      <RoleErrorBoundary>
        <RoleManagementSection />
      </RoleErrorBoundary>
    </div>
  );
}
