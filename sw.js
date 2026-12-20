const CACHE_NAME = "birthday-quest-shell-v31";
const BASE_URL = new URL("./", self.location.href);
const THREE_MODULE_URLS = [
  "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js",
  "https://unpkg.com/three@0.160.0/build/three.module.min.js",
];
const FIREBASE_SDK_URLS = [
  "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js",
  "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js",
];
const FIREBASE_COMPAT_SDK_URLS = [
  "https://www.gstatic.com/firebasejs/11.6.1/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth-compat.js",
  "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore-compat.js",
];
const NOTIFICATION_DB_NAME = "birthday-quest-notifications";
const NOTIFICATION_DB_VERSION = 1;
const NOTIFICATION_SYNC_TAG = "birthday-quest-notifications";
let firebaseSdkPromise = null;
let firebaseConfigCache = null;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(async (cache) => {
        await cache.addAll([
          "./",
          "./index.html",
          "./manifest.webmanifest",
          "./icon.svg",
          "./icon-192.png",
          "./icon-512.png",
          "./apple-touch-icon.png",
        ].map((path) => new URL(path, BASE_URL).href));
        await Promise.allSettled([...FIREBASE_SDK_URLS, ...FIREBASE_COMPAT_SDK_URLS, ...THREE_MODULE_URLS].map((url) => cache.add(url)));
      })
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith("birthday-quest-") && key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function openNotificationDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NOTIFICATION_DB_NAME, NOTIFICATION_DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("cursors")) database.createObjectStore("cursors", { keyPath: "uid" });
      if (!database.objectStoreNames.contains("settings")) database.createObjectStore("settings", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getCursor(uid) {
  const database = await openNotificationDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction("cursors", "readonly").objectStore("cursors").get(uid);
    request.onsuccess = () => {
      resolve(Number(request.result?.at) || 0);
      database.close();
    };
    request.onerror = () => {
      reject(request.error);
      database.close();
    };
  });
}

async function advanceCursor(uid, at) {
  const timestamp = Number(at);
  if (!uid || !Number.isFinite(timestamp) || timestamp <= 0) return;
  const database = await openNotificationDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("cursors", "readwrite");
    const store = transaction.objectStore("cursors");
    const request = store.get(uid);
    request.onsuccess = () => store.put({ uid, at: Math.max(Number(request.result?.at) || 0, timestamp) });
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error);
    };
  });
}

async function getSetting(id) {
  const database = await openNotificationDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction("settings", "readonly").objectStore("settings").get(id);
    request.onsuccess = () => {
      resolve(request.result?.value || null);
      database.close();
    };
    request.onerror = () => {
      reject(request.error);
      database.close();
    };
  });
}

async function saveSetting(id, value) {
  const database = await openNotificationDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("settings", "readwrite");
    transaction.objectStore("settings").put({ id, value });
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error);
    };
  });
}

function validFirebaseConfig(config) {
  return Boolean(config) && ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId"]
    .every((key) => typeof config[key] === "string" && config[key].trim().length > 0);
}

function waitForAuth(auth) {
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise((resolve) => {
    let unsubscribe = () => {};
    const timeout = setTimeout(() => {
      unsubscribe();
      resolve(null);
    }, 3500);
    unsubscribe = auth.onAuthStateChanged((account) => {
      if (!account) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve(account);
    }, () => {
      clearTimeout(timeout);
      unsubscribe();
      resolve(null);
    });
  });
}

async function loadFirebaseCompatSdk() {
  for (const url of FIREBASE_COMPAT_SDK_URLS) {
    const response = await caches.match(url) || await fetch(url);
    if (!response.ok) throw new Error(`Firebase SDK failed to load: ${response.status}`);
    const source = await response.text();
    importScripts(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`);
  }
}

async function getFirebaseServices() {
  const config = firebaseConfigCache || await getSetting("firebase");
  if (!validFirebaseConfig(config)) {
    firebaseSdkPromise = null;
    return null;
  }
  firebaseConfigCache = config;
  if (!firebaseSdkPromise) {
    firebaseSdkPromise = (async () => {
      await loadFirebaseCompatSdk();
      const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(config);
      return { db: firebase.firestore(app), auth: firebase.auth() };
    })().catch((error) => {
      firebaseSdkPromise = null;
      throw error;
    });
  }
  const services = await firebaseSdkPromise;
  const user = services.auth.currentUser || await waitForAuth(services.auth);
  return user ? { ...services, user } : null;
}

function timestampMillis(value) {
  const millis = value?.toMillis?.() ?? (value ? new Date(value).getTime() : 0);
  return Number.isFinite(millis) ? millis : 0;
}

async function initializeNotificationCursor(uid, force = false) {
  if (!uid || (!force && await getCursor(uid))) return;
  const services = await getFirebaseServices();
  if (!services || services.user.uid !== uid) return;
  const { db } = services;
  const firestore = firebase.firestore;
  const after = firestore.Timestamp.fromMillis(1);
  const startedAt = Date.now();
  const [chatSnapshot, cloudSnapshot, pictureSnapshot] = await Promise.all([
    db.collection("chatMessages")
      .where("createdAt", ">", after).orderBy("createdAt", "desc").limit(1).get(),
    db.collection("cloudMessages")
      .where("createdAt", ">", after).orderBy("createdAt", "desc").limit(1).get(),
    db.doc("picturePopups", "current").get(),
  ]);
  const latest = [
    timestampMillis(chatSnapshot.docs[0]?.data().createdAt),
    timestampMillis(cloudSnapshot.docs[0]?.data().createdAt),
    timestampMillis(pictureSnapshot.data()?.createdAt),
  ].reduce((newest, value) => Math.max(newest, value), 0);
  await advanceCursor(uid, Math.max(latest, startedAt));
}

async function showBackgroundNotification(title, body, tag, page, id = "") {
  if (!("Notification" in self) || self.Notification.permission !== "granted") return;
  await self.registration.showNotification(title, {
    body: String(body || "").slice(0, 240),
    icon: new URL("icon-192.png", BASE_URL).href,
    badge: new URL("icon-192.png", BASE_URL).href,
    tag,
    data: { url: BASE_URL.href, page, id: String(id || "") },
  });
}

async function runNotificationCheck() {
  if (!("Notification" in self) || self.Notification.permission !== "granted") return;
  const expectedUid = await getSetting("notificationUid");
  if (!expectedUid) return;
  const services = await getFirebaseServices();
  if (!services || services.user.uid !== expectedUid) return;
  const { db, user } = services;
  const cursor = await getCursor(user.uid);
  if (!cursor) {
    await initializeNotificationCursor(user.uid);
    return;
  }
  const firestore = firebase.firestore;
  const after = firestore.Timestamp.fromMillis(cursor);
  const [chatSnapshot, cloudSnapshot, pictureSnapshot] = await Promise.all([
    db.collection("chatMessages")
      .where("createdAt", ">", after).orderBy("createdAt", "desc").get(),
    db.collection("cloudMessages")
      .where("createdAt", ">", after).orderBy("createdAt", "desc").get(),
    db.doc("picturePopups", "current").get(),
  ]);
  const events = [];
  chatSnapshot.docs.forEach((document) => events.push({ kind: "chat", id: document.id, data: document.data() }));
  cloudSnapshot.docs.forEach((document) => events.push({ kind: "cloud", id: document.id, data: document.data() }));
  if (pictureSnapshot.exists()) {
    const data = pictureSnapshot.data();
    if (data.popupId) events.push({ kind: "picture", id: String(data.popupId), data });
  }
  events.sort((a, b) => timestampMillis(a.data.createdAt) - timestampMillis(b.data.createdAt));
  let newest = cursor;
  for (const event of events) {
    const createdAt = timestampMillis(event.data.createdAt);
    if (createdAt <= cursor) continue;
    newest = Math.max(newest, createdAt);
    if (event.data.senderId === user.uid || event.data.createdBy === user.uid) continue;
    if (event.kind === "chat") {
      const name = event.data.senderRole === "admin" ? "Zyrel" : "Shane";
      await showBackgroundNotification(`New message from ${name}`, event.data.text || "", `birthday-quest-chat-${event.id}`, "chat");
    } else if (event.kind === "cloud") {
      const duration = Number(event.data.durationSeconds);
      const expiresAt = createdAt && [20, 30, 60, 300, 900, 3600].includes(duration) ? createdAt + duration * 1000 : 0;
      if (expiresAt <= Date.now()) continue;
      await showBackgroundNotification("A new note is floating in the clouds", event.data.text || "", `birthday-quest-cloud-${event.id}`, "picnic");
    } else {
      const name = event.data.senderRole === "viewer" ? "Shane" : "Zyrel";
      await showBackgroundNotification("A picture just arrived", `${name} sent you a picture.`, `birthday-quest-picture-${event.id}`, "picture", event.id);
    }
  }
  if (newest > cursor) await advanceCursor(user.uid, newest);
}

self.addEventListener("message", (event) => {
  const type = event.data?.type;
  if (type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }
  if (type === "SET_NOTIFICATION_CONFIG" && validFirebaseConfig(event.data.config)) {
    firebaseConfigCache = event.data.config;
    const uid = typeof event.data.uid === "string" ? event.data.uid : "";
    event.waitUntil(Promise.all([
      saveSetting("firebase", event.data.config),
      saveSetting("notificationUid", uid),
    ]).then(() => {
      if (uid) return initializeNotificationCursor(uid);
    }));
    return;
  }
  if (type === "NOTIFICATION_SEEN" && typeof event.data.uid === "string") {
    event.waitUntil(advanceCursor(event.data.uid, event.data.at));
    return;
  }
  if (type === "NOTIFICATION_CURSOR_READY" && typeof event.data.uid === "string") {
    event.waitUntil(initializeNotificationCursor(event.data.uid));
    return;
  }
  if (type === "NOTIFICATION_PERMISSION_GRANTED" && typeof event.data.uid === "string") {
    event.waitUntil(initializeNotificationCursor(event.data.uid, true));
    return;
  }
  if (type === "CHECK_NOTIFICATIONS") event.waitUntil(runNotificationCheck());
});

self.addEventListener("periodicsync", (event) => {
  if (event.tag === NOTIFICATION_SYNC_TAG) event.waitUntil(runNotificationCheck());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || BASE_URL.href);
  const page = event.notification.data?.page || "";
  const id = event.notification.data?.id || "";
  if (page === "chat") target.searchParams.set("notification", "chat");
  else if (page === "picture") {
    target.searchParams.set("notification", "picture");
    if (id) target.searchParams.set("picture", String(id));
  } else if (["picnic", "gallery"].includes(page)) target.hash = page;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clients) => {
    const existing = clients[0];
    if (!existing) return self.clients.openWindow(target.href);
    const existingUrl = new URL(existing.url);
    if (existingUrl.origin !== target.origin || existingUrl.pathname !== target.pathname) await existing.navigate(target.href);
    await existing.focus();
    if (page) existing.postMessage({ type: "OPEN_NOTIFICATION_PAGE", page, id });
  }));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const firebaseSdk = url.origin === "https://www.gstatic.com"
    && url.pathname.startsWith("/firebasejs/11.6.1/");
  const threeModule = THREE_MODULE_URLS.includes(request.url);

  if (firebaseSdk || threeModule) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((response) => {
        if (response.ok) caches.open(CACHE_NAME).then((cache) => cache.put(request, response.clone()));
        return response;
      }))
    );
    return;
  }

  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE_URL.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) caches.open(CACHE_NAME).then((cache) => cache.put(BASE_URL.href, response.clone()));
          return response;
        })
        .catch(() => caches.match(BASE_URL.href).then((cached) => cached || caches.match(new URL("./index.html", BASE_URL).href)))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request).then((response) => {
      if (response.ok) caches.open(CACHE_NAME).then((cache) => cache.put(request, response.clone()));
      return response;
    }))
  );
});
