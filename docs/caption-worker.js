self.addEventListener("install", event => {
  event.waitUntil(self.skipWaiting());
});
self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener("notificationclick", event => {
  if (event.notification.tag !== "chai-caption-review") return;
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL("./?view=captions#pending", self.registration.scope).href;
    const windows = await self.clients.matchAll({type:"window",includeUncontrolled:true});
    const studio = windows.find(client => client.url === target);
    if (studio) return studio.focus();
    return self.clients.openWindow(target);
  })());
});
