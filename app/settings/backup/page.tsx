"use client";

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  Download,
  Upload,
  Database,
  AlertTriangle,
  ShieldCheck,
  FileArchive,
  History,
  CheckCircle2,
  XCircle,
  Loader2,
  FolderOpen,
  Settings,
  Pencil,
  Lock,
  X
} from 'lucide-react';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";


// Declare the electron API
declare global {
  interface Window {
    electron: {
      openFolder: (path: string) => Promise<boolean>;
      getAppPaths: () => Promise<{ userData: string; autoBackup: string; isCustom: boolean }>;
      selectFolder: () => Promise<string | null>;
      saveConfig: (data: any) => Promise<boolean>;
    }
  }
}

export default function BackupPage() {
  const router = useRouter();
  const { hasPermission } = usePermissions();
  const { showConfirm } = useModal();
  const [exporting, setExporting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const isBusy = exporting || restoring;
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [appPaths, setAppPaths] = useState<{ userData: string; autoBackup: string; isCustom: boolean } | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const fetchPaths = useCallback(async () => {
    try {
      if (typeof window !== 'undefined' && window.electron && typeof window.electron.getAppPaths === 'function') {
        const paths = await window.electron.getAppPaths();
        setAppPaths(paths);
      }
    } catch (err) {
      console.error('Failed to get app paths:', err);
    }
  }, []);

  useEffect(() => {
    fetchPaths();
  }, [fetchPaths]);

  // Lock and prevent window refresh/close during export or restore
  useEffect(() => {
    if (!isBusy) return;

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
      return '';
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isBusy]);

  const handleCancelExport = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setExporting(false);
    setError('Database export was cancelled.');
    setTimeout(() => setError(null), 3000);
  };

  // Prevent Escape key from navigating away (intercepting GlobalNavigation router.back())
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        // If currently exporting, Esc cancels the export safely
        if (exporting) {
          handleCancelExport();
        }
      }
    };

    // Capture phase intercepts before GlobalNavigation's listener
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [exporting]);

  if (!hasPermission('BACKUP_RESTORE', 'view')) {
      return <div className="p-8 text-center text-red-500 font-bold">Access Denied</div>;
  }

  const handleExport = async () => {
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setExporting(true);
    setError(null);
    setSuccess(null);

    try {
      const response = await authenticatedFetch('/api/backup/export', {
        signal: controller.signal
      });

      if (!response.ok) throw new Error('Failed to generate backup');

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;

      const contentDisposition = response.headers.get('Content-Disposition');
      const filename = contentDisposition
        ? contentDisposition.split('filename=')[1].replace(/"/g, '')
        : `PayPlus_Backup_${new Date().toISOString().split('T')[0]}.zip`;

      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();

      setSuccess('Database exported successfully as a .zip file!');
    } catch (err: any) {
      if (err.name === 'AbortError' || controller.signal.aborted) {
        setError('Database export was cancelled.');
        return;
      }
      console.error('Export error:', err);
      setError(err.message || 'Failed to export database. Please try again.');
    } finally {
      setExporting(false);
      abortControllerRef.current = null;
    }
  };

  const handleOpenAutoBackup = async () => {
    if (appPaths?.autoBackup) {
      await window.electron.openFolder(appPaths.autoBackup);
    }
  };

  const handleChangeBackupPath = async () => {
    try {
      const selectedPath = await window.electron.selectFolder();
      if (selectedPath) {
        await window.electron.saveConfig({ customBackupPath: selectedPath });
        await fetchPaths();
        setSuccess('Backup location updated successfully!');
        setTimeout(() => setSuccess(null), 3000);
      }
    } catch (err) {
      console.error('Failed to change backup path:', err);
      setError('Failed to update backup folder.');
    }
  };

  const handleRestore = async (file: File) => {
    const fileName = file.name.toLowerCase();
    if (!fileName.endsWith('.sql') && !fileName.endsWith('.zip')) {
      setError('Please select a valid .sql or .zip backup file');
      return;
    }

    const confirmed = await showConfirm(
      'CRITICAL WARNING: Restoring a backup will COMPLETELY OVERWRITE your current database. This action cannot be undone. Are you absolutely sure you want to proceed?'
    );

    if (!confirmed) return;

    setRestoring(true);
    setError(null);
    setSuccess(null);

    const formData = new FormData();
    formData.append('file', file);

    try {
      const response = await authenticatedFetch('/api/backup/import', {
        method: 'POST',
        body: formData,
      });

      const result = await response.json();

      if (result.success) {
        setSuccess('Database restored successfully! Application will now refresh.');
        setTimeout(() => {
          window.location.href = '/';
        }, 3000);
      } else {
        throw new Error(result.error || 'Failed to restore database');
      }
    } catch (err: any) {
      console.error('Restore error:', err);
      setError(err.message || 'Internal error during restore');
    } finally {
      setRestoring(false);
    }
  };

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleRestore(file);
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (isBusy) return;
    const file = e.dataTransfer.files?.[0];
    if (file) handleRestore(file);
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4 md:p-6 lg:p-8">
      {/* Full-screen blocking modal when Export or Restore is running */}
      {isBusy && (
        <div 
          className="fixed inset-0 z-[99999] bg-slate-950/75 backdrop-blur-md flex flex-col items-center justify-center p-4 sm:p-6 select-none animate-in fade-in duration-300 pointer-events-auto"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-3xl shadow-2xl border border-gray-100 p-8 max-w-md w-full text-center flex flex-col items-center relative overflow-hidden">
            {/* Top decorative gradient bar */}
            <div className={`absolute top-0 left-0 right-0 h-2 bg-gradient-to-r ${
              restoring 
                ? 'from-amber-500 via-orange-500 to-red-500' 
                : 'from-blue-600 via-indigo-600 to-cyan-500'
            }`} />

            {/* Icon */}
            <div className={`w-20 h-20 rounded-2xl flex items-center justify-center mb-5 shadow-inner ${
              restoring ? 'bg-amber-50 text-amber-600' : 'bg-blue-50 text-blue-600'
            }`}>
              <Loader2 className="w-10 h-10 animate-spin" />
            </div>

            {/* Heading */}
            <h2 className="text-xl font-bold text-gray-900 mb-2">
              {restoring ? 'Restoring Database...' : 'Exporting Database...'}
            </h2>

            {/* Subtext */}
            <p className="text-sm text-gray-600 mb-6 leading-relaxed">
              {restoring
                ? 'Applying backup tables and records to the database. This process may take a minute or two depending on network speed.'
                : 'Generating and compressing your database snapshot into a ZIP file. Please wait.'}
            </p>

            {/* Warning Box */}
            <div className={`w-full p-3.5 rounded-xl border flex items-start gap-3 text-left ${
              restoring
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}>
              <AlertTriangle className={`w-5 h-5 shrink-0 mt-0.5 ${
                restoring ? 'text-red-600' : 'text-amber-600'
              }`} />
              <div className="text-xs leading-relaxed">
                <p className="font-bold flex items-center gap-1.5 mb-0.5">
                  <Lock className="w-3.5 h-3.5" />
                  Navigation Locked
                </p>
                <p className="text-gray-600">
                  {restoring
                    ? 'Do NOT navigate away, refresh, or close the application until the restore is complete.'
                    : 'Do NOT switch pages or close the app until the download is finished.'}
                </p>
              </div>
            </div>

            {/* Cancel Button during Export */}
            {exporting && (
              <button
                type="button"
                onClick={handleCancelExport}
                className="mt-5 w-full py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 font-semibold text-sm rounded-xl transition-all cursor-pointer flex items-center justify-center gap-2 active:scale-95 border border-gray-300 shadow-sm"
              >
                <X className="w-4 h-4 text-gray-500" />
                Cancel Export
              </button>
            )}
          </div>
        </div>
      )}

      <div className="w-full">
        {/* Header */}
        <div className="mb-8">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <h1 className="text-2xl md:text-3xl font-bold text-gray-900">Backup & Recovery</h1>
              <p className="text-gray-600 mt-2">Manage your database safety and system maintenance</p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => router.back()}
                className="px-4 py-2.5 bg-white border border-gray-300 hover:bg-gray-50 rounded-xl text-sm font-semibold text-gray-700 flex items-center gap-2 shadow-sm transition-all cursor-pointer active:scale-95"
              >
                <X className="w-4 h-4 text-gray-500" />
                Cancel
              </button>
              <div className="px-4 py-2.5 bg-white border border-gray-200 rounded-xl text-sm font-semibold text-blue-600 flex items-center gap-2 shadow-sm">
                <ShieldCheck className="w-5 h-5" />
                System Protected
              </div>
            </div>
          </div>
        </div>

        {/* Notifications */}
        {success && (
          <div className="mb-6 p-4 bg-green-50 border border-green-200 rounded-xl flex items-center gap-3 animate-in fade-in slide-in-from-top-2 duration-300">
            <CheckCircle2 className="w-5 h-5 text-green-600" />
            <span className="text-green-800 font-semibold text-sm">{success}</span>
          </div>
        )}

        {error && (
          <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-xl flex items-center gap-3 animate-in fade-in slide-in-from-top-2 duration-300">
            <XCircle className="w-5 h-5 text-red-600" />
            <span className="text-red-800 font-semibold text-sm">{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">

          {/* Export Card */}
          <div className="bg-white rounded-2xl shadow-lg border border-gray-200 p-8 flex flex-col h-full">
            <div className="w-14 h-14 rounded-2xl bg-blue-50 flex items-center justify-center mb-6">
              <Download className="w-7 h-7 text-blue-600" />
            </div>
            <h2 className="text-xl font-bold text-gray-900 mb-3">Manual Export</h2>
            <p className="text-gray-600 mb-8 text-sm leading-relaxed flex-grow">
              Generate a complete snapshot of your entire payroll database. This includes all company profiles, employee records, attendance logs, and processed payroll history.
            </p>
            {(hasPermission('BACKUP_RESTORE', 'create') || hasPermission('BACKUP_RESTORE', 'delete')) ? (
              <button
                onClick={handleExport}
                disabled={isBusy}
                className="w-full py-3.5 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-xl font-bold text-sm flex items-center justify-center gap-2 hover:opacity-90 transition-all shadow-md active:scale-95 disabled:opacity-50 cursor-pointer"
              >
                {exporting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Database className="w-5 h-5" />}
                {exporting ? 'Generating...' : 'Export current database'}
              </button>
            ) : (
              <div className="w-full py-3 bg-red-50 text-red-600 border border-red-100 rounded-xl font-bold text-[10px] uppercase flex items-center justify-center gap-2">
                <AlertTriangle className="w-3 h-3" />
                Read Only
              </div>
            )}
          </div>

          {/* Restore Card */}
          <div
            onDragOver={(e) => { e.preventDefault(); if (!isBusy) setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`bg-white rounded-2xl shadow-lg border-2 border-dashed ${isDragging ? 'border-blue-500 bg-blue-50/30' : 'border-gray-200'} p-8 flex flex-col h-full transition-all`}
          >
            <div className="w-14 h-14 rounded-2xl bg-orange-50 flex items-center justify-center mb-6">
              <Upload className="w-7 h-7 text-orange-600" />
            </div>
            <h2 className="text-xl font-bold text-gray-900 mb-3">Restore state</h2>
            <p className="text-gray-600 mb-8 text-sm leading-relaxed flex-grow">
              Upload a previously exported .zip or .sql backup. <br /><br />
              <span className="text-red-500 font-semibold italic">Note: All current data will be permanently replaced with the information in the backup file.</span>
            </p>

            {(hasPermission('BACKUP_RESTORE', 'create') || hasPermission('BACKUP_RESTORE', 'delete')) ? (
              <label className={`cursor-pointer ${isBusy ? 'opacity-50 pointer-events-none' : ''}`}>
                <input
                  type="file"
                  accept=".sql,.zip,application/zip"
                  onChange={onFileChange}
                  className="hidden"
                  disabled={isBusy}
                />
                <div className="w-full py-3.5 border-2 border-orange-500 text-orange-600 rounded-xl font-bold text-sm flex items-center justify-center gap-2 hover:bg-orange-50 transition-all active:scale-95">
                  {restoring ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileArchive className="w-5 h-5" />}
                  {restoring ? 'Processing...' : 'Select Backup File'}
                </div>
              </label>
            ) : (
              <div className="w-full py-3 bg-red-50 text-red-600 border border-red-100 rounded-xl font-bold text-[10px] uppercase flex items-center justify-center gap-2">
                <AlertTriangle className="w-3 h-3" />
                Read Only
              </div>
            )}
          </div>
        </div>

        {/* Maintenance Info */}
        <div className="mt-8 bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
          <div className="flex items-center gap-3 mb-6">
            <History className="w-5 h-5 text-gray-500" />
            <h3 className="text-sm font-bold text-gray-700 uppercase tracking-wider">Automated Safety Protocols</h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="flex gap-4">
              <div className="p-2 bg-green-50 rounded-lg h-fit">
                <ShieldCheck className="w-5 h-5 text-green-600" />
              </div>
              <div>
                <p className="text-sm font-bold text-gray-800 mb-1">Launch Snapshots</p>
                <p className="text-xs text-gray-500 leading-relaxed">
                  The system automatically creates a protective checkpoint every time you launch the application.
                </p>
              </div>
            </div>

            <div className="flex gap-4">
              <div className="p-2 bg-amber-50 rounded-lg h-fit">
                <AlertTriangle className="w-5 h-5 text-amber-600" />
              </div>
              <div className="flex-grow">
                <div className="flex items-center justify-between mb-1">
                  <p className="text-sm font-bold text-gray-800">Backup Destination</p>
                  <div className="flex gap-2">
                    {hasPermission('BACKUP_RESTORE', 'edit') && (
                      <button 
                        onClick={handleChangeBackupPath}
                        className="flex items-center gap-1.5 text-[10px] font-bold text-amber-600 hover:text-amber-700 uppercase tracking-wider"
                      >
                        <Pencil className="w-3 h-3" />
                        Change Folder
                      </button>
                    )}
                    <button 
                      onClick={handleOpenAutoBackup}
                      className="flex items-center gap-1.5 text-[10px] font-bold text-blue-600 hover:text-blue-700 uppercase tracking-wider"
                    >
                      <FolderOpen className="w-3 h-3" />
                      View Files
                    </button>
                  </div>
                </div>
                <p className="text-xs text-gray-500 leading-relaxed mb-3">
                  {appPaths?.isCustom 
                    ? "Your backups are being saved to your selected custom folder." 
                    : "Custom Location: If you successfully use the \"Change Folder\" button, it will save to whatever folder you selected."}
                </p>
                {appPaths && (
                  <div className="p-2 bg-gray-50 rounded-lg border border-gray-100 flex items-center justify-between group cursor-pointer" onClick={handleOpenAutoBackup}>
                    <div className="flex items-center gap-2 overflow-hidden">
                       <Database className="w-3 h-3 text-gray-400 shrink-0" />
                       <span className="text-[9px] font-mono text-gray-400 break-all leading-tight uppercase tracking-tight truncate">
                         {appPaths.isCustom ? appPaths.autoBackup : "Backup Folder: System Default"}
                       </span>
                    </div>
                    {appPaths.isCustom && (
                      <span className="shrink-0 text-[8px] font-bold px-1.5 py-0.5 bg-blue-50 text-blue-600 rounded border border-blue-100 uppercase tracking-tighter">
                        Custom
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
