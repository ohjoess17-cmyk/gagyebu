/* 폰 알림을 받는 서비스 워커. 화면 파일을 가로채거나 저장하지 않는다 (알림만 맡는다).
   서버는 내용 없는 신호만 보내고, 알림 글은 여기서 정해진 문장으로 띄운다. */
'use strict';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) => {
  // 아이폰은 신호를 받고 알림을 띄우지 않으면 알림 허락을 거둬 간다. 그래서 받을 때마다 반드시 띄운다.
  event.waitUntil(self.registration.showNotification('가계부', {
    body: '분류를 안 고른 지출이 있어요. 눌러서 골라 주세요.',
    tag: 'uncategorized',
    icon: 'icons/icon-192.png',
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of list) {
      if ('focus' in client) return client.focus();
    }
    return self.clients.openWindow('./');
  })());
});
