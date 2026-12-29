/** Plays one passage at a time and reports where it is, ten times a second. */
const audio = new Audio();
audio.preservesPitch = true;
let current = null;
let timer = 0;

function report(type, extra = {}) {
  if (!current) return;
  chrome.runtime
    .sendMessage({ to: "background-relay", type, tabId: current.tabId, session: current.session, time: audio.currentTime, ...extra })
    .catch(() => undefined);
}

function stop() {
  clearInterval(timer);
  audio.pause();
}

audio.addEventListener("ended", () => {
  clearInterval(timer);
  report("ended");
});
audio.addEventListener("error", () => {
  clearInterval(timer);
  report("failed", { error: "The voice could not be played." });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.to !== "offscreen") return;
  stop();
  if (msg.type !== "play") return;
  current = { tabId: msg.tabId, session: msg.session };
  audio.src = msg.url;
  audio.currentTime = msg.from || 0;
  audio.playbackRate = msg.rate || 1;
  audio.play().then(
    () => {
      clearInterval(timer);
      timer = setInterval(() => report("tick"), 100);
    },
    () => undefined, // replaced by a newer passage, or reported by the error event
  );
});
