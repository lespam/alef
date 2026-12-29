/**
 * Service worker of the offline app. `FILES` (path → content hash) is filled in by the build.
 * Files are cached by hash: an update downloads only what changed, and the running version
 * keeps its own files until the person accepts the update.
 */

const FILES = __FILES__;
/** Needed to open the app; the rest (dictionaries, fonts, sketches) follows in the background. */
const SHELL = __SHELL__;
const CACHE = "luminaread-files";
const scope = new URL("./", self.location).href;
const key = (hash) => `${scope}__file/${hash}`;

async function store(cache, path) {
  const res = await fetch(scope + path, { cache: "no-cache" });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  const data = await res.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const hash = [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  // A newer version is being published right now: try again later.
  if (hash !== FILES[path]) throw new Error(`${path} changed`);
  const headers = { "Content-Type": res.headers.get("Content-Type") ?? "application/octet-stream" };
  await cache.put(key(hash), new Response(data, { headers }));
}

async function missing(cache, paths) {
  const have = new Set((await cache.keys()).map((r) => r.url));
  return paths.filter((p) => !have.has(key(FILES[p])));
}

/** Download `paths`, a few at a time. */
async function save(paths, onProgress) {
  const cache = await caches.open(CACHE);
  const queue = await missing(cache, paths);
  const errors = [];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        await store(cache, p).catch((e) => errors.push(e));
        onProgress?.(queue.length);
      }
    }),
  );
  if (errors.length) throw errors[0];
}

self.addEventListener("install", (e) => e.waitUntil(save(SHELL)));

self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const current = new Set(Object.values(FILES).map(key));
      for (const r of await cache.keys()) if (!current.has(r.url)) await cache.delete(r);
      await self.clients.claim();
    })(),
  ),
);

let saving = null;
self.addEventListener("message", (e) => {
  if (e.data === "activate") return void self.skipWaiting();
  if (e.data !== "save-all") return;
  const total = Object.keys(FILES).length;
  const tell = async (state) => {
    for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage(state);
  };
  saving ??= (async () => {
    let last = 0;
    try {
      await save(Object.keys(FILES), (left) => {
        if (Date.now() - last < 300) return;
        last = Date.now();
        void tell({ saved: total - left, total });
      });
      await tell({ saved: total, total, failed: false });
    } catch {
      const left = await missing(await caches.open(CACHE), Object.keys(FILES));
      await tell({ saved: total - left.length, total, failed: true });
    } finally {
      saving = null;
    }
  })();
  e.waitUntil(saving);
});

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET" || !request.url.startsWith(scope)) return;
  const path = request.mode === "navigate" ? "index.html" : decodeURI(new URL(request.url).pathname).slice(new URL(scope).pathname.length);
  const hash = FILES[path];
  if (!hash) return;
  e.respondWith(caches.open(CACHE).then(async (c) => (await c.match(key(hash))) ?? fetch(request)));
});
