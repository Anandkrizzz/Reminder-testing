/* sw.js (MediMate push demo): shows the reminder the moment the server pushes it, even when the site is closed */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: 'MediMate', body: e.data ? e.data.text() : '' }; }
  const shown = self.registration.showNotification(d.title || 'MediMate reminder', {
    body: d.body || '', tag: d.tag || d.doseId || 'medimate', requireInteraction: true,
    data: { doseId: d.doseId, profileId: d.profileId, voice: d.voice },
    actions: d.doseId ? [{ action: 'taken', title: 'Taken' }, { action: 'snooze', title: 'Snooze 5 min' }] : []
  });
  // If the app is open on screen, also tell it to speak the reminder (a closed app only gets the notification sound)
  e.waitUntil(shown.then(() => clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .then(all => all.filter(c => c.visibilityState === 'visible').forEach(c => c.postMessage({ type: 'push-received', payload: d }))));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const n = e.notification;
  const { doseId, profileId, voice } = n.data || {};
  e.waitUntil((async () => {
    if ((e.action === 'taken' || e.action === 'snooze') && doseId) {
      // Works with every tab closed. (In the full app this write goes into the sync queue so it also works offline.)
      await fetch('/api/dose-action', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doseId, profileId, action: e.action }) }).catch(() => {});
    }
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    all.forEach(c => c.postMessage({ type: 'dose-action', action: e.action || 'open', doseId }));
    if (e.action) return;                               // a button press does not need to open the app
    // Tapping the notification itself: open MediMate with a reminder card (text always, voice when the notification has it)
    const tap = { title: n.title, body: n.body, voice: voice || null };
    const target = all.find(c => c.url && new URL(c.url).pathname === '/') || all[0];     // the main page, not another test page
    if (target) { target.postMessage({ type: 'tap', tap }); return target.focus(); }
    return clients.openWindow('/?tap=' + encodeURIComponent(JSON.stringify(tap)));
  })());
});

// The page asks which version is running, so an old cached service worker is easy to spot
const SW_VERSION = 'tap-card-2';
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'version' && e.source) e.source.postMessage({ type: 'version', version: SW_VERSION });
});

// The browser can replace a device's push subscription at any time. Register the new one so reminders do not silently stop.
self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil((async () => {
    const toBytes = b64 => { const t = (b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'); const raw = atob(t); return Uint8Array.from(raw, c => c.charCodeAt(0)); };
    const key = (await (await fetch('/api/vapid-public-key')).json()).key;
    const sub = e.newSubscription || await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(key) });
    await fetch('/api/resubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldEndpoint: e.oldSubscription && e.oldSubscription.endpoint, subscription: sub.toJSON() }) });
  })());
});
