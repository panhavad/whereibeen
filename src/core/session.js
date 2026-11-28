import { ApiError, apiGet } from './api.js';
import { adoptLegacyData, loadData, setProfile, store } from './store.js';

const LEGACY_KEY = 'wib.legacyProfile';

/** Maps the server user to the profile shape the views use. */
export function toProfile(user) {
  return {
    mode: 'account',
    sub: `u${user.id}`,
    id: user.id,
    email: user.email,
    name: user.name,
    givenName: (user.name || '').split(' ')[0] || user.email.split('@')[0],
    picture: user.picture || '',
    role: user.role,
    approved: user.approved,
    expiresAt: user.expiresAt,
    locked: user.locked,
    lockReason: user.lockReason,
    totpEnabled: user.totpEnabled,
    mustChangePassword: user.mustChangePassword,
    hasPassword: user.hasPassword,
    google: user.google,
    googleSub: user.googleSub,
  };
}

export const isAccount = () => store.profile?.mode === 'account';
export const isAdmin = () => isAccount() && store.profile.role === 'admin';

/** Signed in but not allowed to use the app yet: pending approval, expired, or must change password. */
export const isLocked = () => isAccount() && (!!store.profile.locked || !!store.profile.mustChangePassword);

export function syncLockClass() {
  document.body.classList.toggle('account-locked', isAccount() && !!store.profile.locked);
}

function legacyKeys(user) {
  let legacy = null;
  try {
    legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null');
  } catch {
    /* ignore */
  }
  return [user.googleSub && `wib.data.${user.googleSub}`, legacy?.sub && `wib.data.${legacy.sub}`, 'wib.data.local'].filter(Boolean);
}

/** Applies a user object returned by the API (sign-in, /api/me, license, password change). */
export async function applyUser(user) {
  const sameUser = store.profile?.mode === 'account' && store.profile.id === user.id;
  const profile = toProfile(user);
  if (sameUser) {
    store.profile = profile;
    localStorage.setItem('wib.profile', JSON.stringify(profile));
  } else {
    await setProfile(profile);
    if (await adoptLegacyData(legacyKeys(user))) localStorage.removeItem(LEGACY_KEY);
  }
  syncLockClass();
  return profile;
}

/** Returns the signed-in user, null when signed out, or undefined when the server is unreachable. */
export async function fetchMe() {
  try {
    return (await apiGet('/api/me')).user;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    return undefined;
  }
}

/** Boot: resolve who is signed in. Offline, a cached account profile keeps the local globe usable. */
export async function initSession() {
  const cached = store.profile;
  if (cached?.mode === 'demo') {
    await loadData();
    return;
  }
  // Profiles from before accounts existed (local-only / browser Google sign-in): remember them so
  // their data can be adopted by the first account that signs in here.
  if (cached && cached.mode !== 'account') {
    localStorage.setItem(LEGACY_KEY, JSON.stringify({ sub: cached.sub, name: cached.name }));
    await setProfile(null);
  }
  const user = await fetchMe();
  if (user) await applyUser(user);
  else if (user === null && store.profile) await setProfile(null);
  else await loadData();
  syncLockClass();
}

/** Re-reads the account (e.g. after approval) and reports whether anything relevant changed. */
export async function refreshSession() {
  const before = JSON.stringify([store.profile?.locked, store.profile?.lockReason, store.profile?.role, store.profile?.expiresAt, store.profile?.mustChangePassword]);
  const user = await fetchMe();
  if (user === null && isAccount()) {
    await setProfile(null);
    syncLockClass();
    return 'signed-out';
  }
  if (!user) return 'unchanged';
  const p = await applyUser(user);
  const after = JSON.stringify([p.locked, p.lockReason, p.role, p.expiresAt, p.mustChangePassword]);
  return before === after ? 'unchanged' : 'changed';
}
