import { authenticatedFetch } from '@/app/utils/authHelper';

const BASE = '/api/biometric-sync/find-device';

export type ApiResponse<T> = T & { success: boolean; message?: string };

export async function callFindDevice<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<ApiResponse<T>> {
  const res = await authenticatedFetch(`${BASE}/${path}`, body === undefined ? { signal } : { method: 'POST', body: JSON.stringify(body), signal });
  const data = await res.json().catch(() => ({ success: false, message: `HTTP ${res.status}` }));
  if (!res.ok && data.success !== false) return { ...data, success: false, message: data.message || `HTTP ${res.status}` };
  return data;
}
