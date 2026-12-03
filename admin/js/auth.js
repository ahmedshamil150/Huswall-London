/**
 * Admin session helpers.
 *
 * The Worker sets an HttpOnly, SameSite=Strict cookie on /api/admin/login.
 * No token is stored in JavaScript, so an XSS bug cannot exfiltrate the
 * session. Every admin endpoint re-checks the cookie server-side.
 */

async function parseResponse(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `Request failed (${response.status}).`);
    error.code = payload?.error?.code || 'REQUEST_FAILED';
    error.status = response.status;
    error.details = payload?.error?.details;
    throw error;
  }
  return payload;
}

export async function adminFetch(path, { method = 'GET', body, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';

  let response;
  try {
    response = await fetch(`/api/admin${path}`, {
      method,
      credentials: 'same-origin',
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch {
    throw Object.assign(new Error('We could not reach the server. Check your connection and try again.'), {
      code: 'NETWORK_ERROR',
      status: 0
    });
  }
  return parseResponse(response);
}

export async function adminUpload(file, folder = 'products') {
  const form = new FormData();
  form.append('file', file);
  form.append('folder', folder);

  let response;
  try {
    response = await fetch('/api/admin/uploads', {
      method: 'POST',
      credentials: 'same-origin',
      body: form
    });
  } catch {
    throw Object.assign(new Error('The upload could not reach the server.'), {
      code: 'NETWORK_ERROR',
      status: 0
    });
  }
  return parseResponse(response);
}

export async function getSession() {
  try {
    const data = await adminFetch('/me');
    return data.admin ?? null;
  } catch (error) {
    if (error?.status === 401 || error?.status === 403) return null;
    throw error;
  }
}

export async function getProfile() {
  return getSession();
}

export async function signIn(email, password) {
  return adminFetch('/login', { method: 'POST', body: { email, password } });
}

export async function signOut() {
  try {
    await adminFetch('/logout', { method: 'POST' });
  } catch {
    // A failed logout still clears the UI; the cookie expires server-side.
  }
}
