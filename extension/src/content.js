/**
 * LuminaRead in a web page: read aloud with highlighting, word lookup, and clipping.
 * Injected only when the person asks. It never changes the page's own content: highlights
 * use the CSS Custom Highlight API and the controls live in a closed shadow root.
 */
(() => {
  if (window.__luminaRead) return; // already loaded in this page
  window.__luminaRead = true;

  const BLOCKS = "h1,h2,h3,h4,h5,h6,p,li,pre,blockquote,figcaption,td,th,dd,dt,div,section,article,main";
  const SKIP =
    "script,style,noscript,template,svg,nav,aside,footer,form,button,select,textarea,input,iframe,dialog," +
    "[hidden],[aria-hidden=true],[role=navigation],[role=banner],[role=complementary],sup.reference,.mw-editsection";
  const MAX_WORDS = 60;
  const SENTENCE_END = /[.!?…।]["'”’)\]]*$/;

  const send = async (msg) => {
    let r;
    try {
      r = await chrome.runtime.sendMessage({ to: "background", ...msg });
    } catch {
      throw new Error("LuminaRead was updated. Reload this page and try again.");
    }
    if (!r?.ok) throw new Error(r?.error ?? "Something went wrong.");
    return r.data;
  };
  const language = () => (document.documentElement.lang || "en").trim();

  // ---------------------------------------------------------------- finding the article

  function articleRoot() {
    const weight = (el) => [...el.querySelectorAll("p")].reduce((n, p) => n + (p.closest(SKIP) ? 0 : p.textContent.length), 0);
    const marked = [...document.querySelectorAll("article,main,[role=main]")];
    // The smallest marked region that still holds most of the page's paragraphs.
    const all = weight(document.body);
    const good = marked.map((el) => [el, weight(el)]).filter(([, w]) => w > 200 && w >= all * 0.5);
    if (good.length) return good.sort((a, b) => a[0].textContent.length - b[0].textContent.length)[0][0];
    // Otherwise the element whose own paragraphs hold the most text.
    const scores = new Map();
    for (const p of document.querySelectorAll("p")) {
      if (!p.parentElement || p.closest(SKIP)) continue;
      scores.set(p.parentElement, (scores.get(p.parentElement) ?? 0) + p.textContent.length);
    }
    const best = [...scores].sort((a, b) => b[1] - a[1])[0];
    return best && best[1] >= all * 0.5 && best[1] > 200 ? best[0] : document.body;
  }

  /** Visible text grouped by block: [{ el, words: [{ text, range parts }] }] in page order. */
  function readBlocks(root) {
    const blocks = [];
    let block = null;
    let word = null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        if (n.matches(SKIP) || n === host || !n.checkVisibility({ visibilityProperty: true })) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === Node.ELEMENT_NODE) {
        if (n.tagName === "BR") word = null;
        continue;
      }
      const el = n.parentElement.closest(BLOCKS) ?? root;
      if (block?.el !== el) {
        block = { el, words: [] };
        blocks.push(block);
        word = null;
      }
      for (const m of n.data.matchAll(/\s+|\S+/g)) {
        if (/\s/.test(m[0][0])) {
          word = null;
        } else if (word) {
          word.text += m[0]; // a word split by formatting: <b>con</b>densation
          word.end = [n, m.index + m[0].length];
        } else {
          word = { text: m[0], start: [n, m.index], end: [n, m.index + m[0].length] };
          block.words.push(word);
        }
      }
    }
    return blocks.filter((b) => b.words.some((w) => /[\p{L}\p{N}]/u.test(w.text)));
  }

  function rangeOf(first, last = first) {
    const r = new Range();
    r.setStart(...first.start);
    r.setEnd(...last.end);
    return r;
  }

  /** Passages short enough to start quickly, cut at sentence ends when possible. */
  function passages(blocks) {
    const out = [];
    for (const { words } of blocks) {
      let from = 0;
      while (from < words.length) {
        let to = Math.min(words.length, from + MAX_WORDS);
        if (to < words.length) {
          for (let i = to; i > from + 10; i--) {
            if (SENTENCE_END.test(words[i - 1].text)) {
              to = i;
              break;
            }
          }
        }
        out.push({ words: words.slice(from, to) });
        from = to;
      }
    }
    return out;
  }

  // ------------------------------------------------------------------------ controls

  const host = document.createElement("div");
  host.style.cssText = "all:initial;position:fixed;inset:auto 0 16px 0;z-index:2147483647;pointer-events:none";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      :host { color-scheme: light dark; }
      * { box-sizing: border-box; }
      .bar, .card { pointer-events:auto; font:14px/1.5 system-ui,sans-serif; color:#1C1C1E; background:#fff; border:1px solid #D8D4C8; box-shadow:0 8px 30px rgba(0,0,0,.18); }
      .bar { width:max-content; max-width:calc(100vw - 24px); margin:0 auto; display:flex; align-items:center; gap:4px; padding:6px 10px; border-radius:999px; }
      .card { width:min(380px,calc(100vw - 24px)); max-height:50vh; overflow:auto; margin:0 auto 10px; padding:14px 16px; border-radius:14px; }
      .card h2 { font-size:17px; margin:0; } .card p, .card ol { margin:6px 0 0; } .card ol { padding-left:20px; }
      .muted { color:#4B4B54; font-size:13px; }
      button, select { font:inherit; color:inherit; background:transparent; border:0; border-radius:8px; padding:6px 10px; cursor:pointer; }
      button:hover, select:hover { background:#F2F0EA; }
      button:disabled { opacity:.5; cursor:default; }
      .main { background:#2563EB; color:#fff; min-width:72px; font-weight:600; } .main:hover { background:#1E40AF; }
      :focus-visible { outline:3px solid #D97706; outline-offset:2px; }
      [hidden] { display:none !important; }
      a { color:#1E40AF; }
      #status { max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      @media (prefers-color-scheme: dark) {
        .bar, .card { color:#ECECEF; background:#1E2026; border-color:#3A3D46; }
        .muted { color:#B4B4BC; } button:hover, select:hover { background:#2A2D35; } select option { background:#1E2026; }
        .main { background:#60A5FA; color:#111215; } .main:hover { background:#93C5FD; } a { color:#93C5FD; }
      }
    </style>
    <div class="card" id="card" role="dialog" aria-label="LuminaRead" hidden></div>
    <div class="bar" id="bar" role="toolbar" aria-label="LuminaRead read aloud" hidden>
      <button id="prev" title="Previous passage" aria-label="Previous passage">◀◀</button>
      <button id="play" class="main">Pause</button>
      <button id="next" title="Next passage" aria-label="Next passage">▶▶</button>
      <select id="rate" aria-label="Speed">${[0.75, 1, 1.25, 1.5, 2].map((r) => `<option value="${r}">${r}×</option>`).join("")}</select>
      <span id="status" class="muted" role="status"></span>
      <button id="close" title="Stop and close" aria-label="Stop and close">✕</button>
    </div>`;
  const $ = (id) => root.getElementById(id);
  const mount = () => host.isConnected || document.documentElement.append(host);

  const sheet = new CSSStyleSheet();
  sheet.replaceSync(
    "::highlight(lumina-sentence){background-color:rgba(37,99,235,.18)} ::highlight(lumina-word){background-color:#FDE047;color:#1C1C1E}",
  );
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const sentenceMark = new Highlight();
  const wordMark = new Highlight();
  wordMark.priority = 1;
  CSS.highlights.set("lumina-sentence", sentenceMark);
  CSS.highlights.set("lumina-word", wordMark);
  const clearMarks = () => (sentenceMark.clear(), wordMark.clear());

  // --------------------------------------------------------------------------- reading

  let queue = [];
  let at = 0;
  let time = 0;
  let active = -1; // word index inside the passage
  let playing = false;
  let session = 0; // answers to an older request are ignored

  function show() {
    mount();
    $("bar").hidden = false;
    $("play").textContent = playing ? "Pause" : "Play";
    $("prev").disabled = at <= 0;
    $("next").disabled = at >= queue.length - 1;
  }
  const status = (text) => ($("status").textContent = text);

  function voiceFor(p) {
    p.voice ??= send({ type: "speak", text: p.words.map((w) => w.text).join(" "), language: language() }).catch((e) => {
      p.voice = null; // let Play try again
      throw e;
    });
    return p.voice;
  }

  async function play(from = 0) {
    const mine = ++session;
    playing = true;
    time = from;
    active = -1;
    show();
    try {
      const passage = queue[at];
      if (!passage.voice) status("Preparing the voice…");
      passage.timings = (await voiceFor(passage)).timings;
      if (mine !== session) return;
      status(`${at + 1} of ${queue.length}`);
      await send({ type: "play", audio: (await passage.voice).audio, from, rate: Number($("rate").value), session: mine });
      if (queue[at + 1]) voiceFor(queue[at + 1]).catch(() => undefined); // ready in advance
    } catch (e) {
      if (mine !== session) return;
      playing = false;
      show();
      status(e.message);
    }
  }

  function pause() {
    session++;
    playing = false;
    show();
    send({ type: "pause" }).catch(() => undefined);
  }

  function stop() {
    pause();
    clearMarks();
    $("bar").hidden = true;
  }

  function jump(step) {
    at = Math.max(0, Math.min(queue.length - 1, at + step));
    clearMarks();
    void play();
  }

  function mark(t) {
    const { words, timings } = queue[at];
    let i = timings.findLastIndex(([start]) => start <= t + 0.02);
    i = Math.min(Math.max(i, 0), words.length - 1);
    if (i === active || !words[i].start[0].isConnected) return; // the page replaced this text
    active = i;
    let a = i;
    let b = i;
    while (a > 0 && !SENTENCE_END.test(words[a - 1].text)) a--;
    while (b < words.length - 1 && !SENTENCE_END.test(words[b].text)) b++;
    const range = rangeOf(words[i]);
    clearMarks();
    try {
      sentenceMark.add(rangeOf(words[a], words[b]));
    } catch {
      /* part of the sentence left the page */
    }
    wordMark.add(range);
    const box = range.getBoundingClientRect();
    if (box.top < 80 || box.bottom > innerHeight - 120) {
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      words[i].start[0].parentElement.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
    }
  }

  function read(selectionOnly) {
    const sel = getSelection();
    const range = selectionOnly && sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : null;
    let blocks = readBlocks(range ? document.body : articleRoot());
    if (range) {
      const inside = (w) => range.comparePoint(...w.end) >= 0 && range.comparePoint(...w.start) <= 0 && !atEdge(w);
      const atEdge = (w) => range.comparePoint(w.end[0], w.end[1] - 1) < 0 || (w.start[0] === range.endContainer && w.start[1] >= range.endOffset);
      blocks = blocks.map((b) => ({ ...b, words: b.words.filter(inside) })).filter((b) => b.words.length);
      sel.removeAllRanges(); // so the highlight is visible
    }
    if (playing) pause();
    clearMarks();
    queue = passages(blocks);
    at = 0;
    if (!queue.length) {
      show();
      status("No text to read was found here.");
      return;
    }
    void play();
  }

  // ------------------------------------------------------------------ lookup and clipping

  function card(build) {
    mount();
    const c = $("card");
    c.replaceChildren();
    build((tag, text, cls) => {
      const el = document.createElement(tag);
      el.textContent = text; // never HTML: definitions and page titles are outside text
      if (cls) el.className = cls;
      c.append(el);
      return el;
    });
    const close = document.createElement("button");
    close.textContent = "Close";
    close.addEventListener("click", () => (c.hidden = true));
    c.append(close);
    c.hidden = false;
  }

  async function lookup(term) {
    if (!term) return;
    const context = (getSelection().anchorNode?.parentElement?.closest(BLOCKS)?.textContent ?? "").replace(/\s+/g, " ").slice(0, 500);
    card((add) => add("p", `Looking up “${term}”…`));
    try {
      const r = await send({ type: "lookup", term, context, language: language().split("-")[0] });
      card((add) => {
        add("h2", r.term ?? term);
        const sound = [r.syllables?.join("·"), r.phonetic].filter(Boolean).join("  ·  ");
        if (sound) add("p", sound, "muted");
        if (r.simple_definition) add("p", r.simple_definition);
        if (r.definitions?.length) {
          const list = add("ol", "");
          for (const d of r.definitions.slice(0, 4)) {
            const li = document.createElement("li");
            li.textContent = d.pos ? `${d.pos}: ${d.text}` : d.text;
            list.append(li);
          }
        }
        if (r.synonyms?.length) add("p", `Similar: ${r.synonyms.slice(0, 6).join(", ")}`, "muted");
        if (!r.simple_definition && !r.definitions?.length) add("p", r.notice ?? "No definition was found.");
      });
    } catch (e) {
      card((add) => add("p", e.message));
    }
  }

  const escape = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  const meta = (...names) => {
    for (const n of names) {
      const v = document.querySelector(`meta[property="${n}"],meta[name="${n}"]`)?.content?.trim();
      if (v) return v;
    }
    return "";
  };

  async function clip() {
    card((add) => add("p", "Saving this page…"));
    try {
      const blocks = readBlocks(articleRoot());
      const title = meta("og:title", "twitter:title") || document.title || location.hostname;
      const html = blocks.map(({ el, words }) => {
        const text = words.map((w) => w.text).join(" ");
        const tag = /^(H[1-6]|LI|PRE)$/.test(el.tagName) ? el.tagName.toLowerCase() : "p";
        return `<${tag}>${escape(tag === "pre" ? el.textContent : text)}</${tag}>`;
      });
      if (!blocks.some((b) => b.el.tagName === "H1")) html.unshift(`<h1>${escape(title)}</h1>`);
      const page = {
        url: location.href,
        title: title.slice(0, 500),
        author: meta("author", "article:author").replace(/^https?:.*/, "").slice(0, 500),
        html: html.join("\n"),
        language: language().slice(0, 16),
      };
      const r = await send({ type: "clip", page });
      card((add) => {
        add("h2", r.created ? "Saved to LuminaRead" : "Already in your library");
        add("p", r.document.title);
        if (r.obsidian_path) add("p", `Also in Obsidian: ${r.obsidian_path}`, "muted");
        if (r.notice) add("p", r.notice, "muted");
      });
    } catch (e) {
      card((add) => add("p", e.message));
    }
  }

  // --------------------------------------------------------------------------- events

  $("play").addEventListener("click", () => (playing ? pause() : void play(time)));
  $("prev").addEventListener("click", () => jump(-1));
  $("next").addEventListener("click", () => jump(1));
  $("close").addEventListener("click", stop);
  $("rate").value = "1";
  $("rate").addEventListener("change", () => playing && void play(time));
  addEventListener("pagehide", () => playing && pause());

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.to !== "content") return;
    if (msg.type === "read") return read(msg.selection);
    if (msg.type === "lookup") return void lookup(msg.term);
    if (msg.type === "clip") return void clip();
    if (msg.session !== session) return;
    if (msg.type === "tick") {
      time = msg.time;
      mark(time);
    } else if (msg.type === "ended") {
      if (at < queue.length - 1) return jump(1);
      playing = false;
      at = 0;
      time = 0;
      clearMarks();
      show();
      status("Finished.");
    } else if (msg.type === "failed") {
      pause();
      status(msg.error);
    }
  });
})();
