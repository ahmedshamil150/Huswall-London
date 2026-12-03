import { adminFetch, adminUpload } from './auth.js';

/**
 * Admin API wrapper. Authentication is an HttpOnly cookie set by the Worker;
 * every /api/admin endpoint re-checks the session server-side.
 */
export async function adminApi(path, { method = 'GET', body } = {}) {
  try {
    return await adminFetch(path, { method, body });
  } catch (error) {
    if (error?.status === 401 || error?.status === 403) {
      window.dispatchEvent(new CustomEvent('admin:unauthorised', { detail: error }));
    }
    throw error;
  }
}

export async function adminUploadImage(file, folder = 'products') {
  return adminUpload(file, folder);
}
