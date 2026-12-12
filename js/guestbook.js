/**
 * Sổ lời nhắn TIX3 — đọc/gửi qua Google Apps Script (scripts/guestbook.gs), sổ "tix3".
 * Cùng cách hiển thị với phần "Lời chúc" của thiệp cưới (nhánh doanh-luyen):
 * lời nhắn thành thiệp nhỏ bay lên trong khung, lần lượt theo làn, lặp lại.
 * Chỉ hiện và cho gửi khi script trả về đúng sổ tix3.
 */
(() => {
  const GUESTBOOK_URL =
    "https://script.google.com/macros/s/AKfycbxXsm3MP-BT5DhXkPrrADvfqhKBt4tMNXfrl_etVDLKcpe3S33ot00J_3xs528L9KYs/exec";
  const BOOK = "tix3";
  const AVATAR_SRC = "images/avatar-96.webp";
  const MAX_MSG = 300;
  const STATIC_LIMIT = 12; // giảm chuyển động: số lời nhắn hiện trong lưới tĩnh
  const RELOAD_MS = 60000;
  const BAD_WORDS = ["địt", "đụ", "lồn", "buồi", "cặc", "đéo", "đĩ", "đm", "dm", "dcm", "đcm", "vcl", "vkl", "vl", "cc", "clm", "cl", "cmm", "dmm", "đmm", "fuck", "shit", "bitch"];
  const TEXT = {
    loading: "Đang tải lời nhắn…",
    notReady: "Sổ lời nhắn đang được chuẩn bị, bạn quay lại sau ít phút nhé.",
    loadFail: "Chưa tải được lời nhắn. Bạn kiểm tra mạng rồi tải lại trang nhé.",
    missing: "Bạn nhập tên và lời nhắn giúp nhé.",
    bad: "Lời nhắn có từ chưa phù hợp, bạn sửa lại giúp nhé.",
    slow: "Bạn vừa gửi rồi, đợi một chút rồi gửi tiếp nhé.",
    sending: "Đang gửi…",
    sent: "Đã gửi lời nhắn. Cảm ơn bạn!",
    sendFail: "Chưa gửi được, bạn thử lại sau ít phút nhé.",
    offline: "Chưa gửi được, bạn kiểm tra mạng rồi thử lại nhé.",
  };

  const stage = document.getElementById("wishStage");
  const empty = document.getElementById("wishEmpty");
  const form = document.getElementById("wishForm");
  const status = document.getElementById("wishStatus");
  const send = document.getElementById("wishSend");
  const left = document.getElementById("wishLeft");
  if (!stage || !form) return;
  const msgEl = form.elements.msg;
  const nameEl = form.elements.name;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const isBad = (text) =>
    text.toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}]+/u).some((w) => BAD_WORDS.includes(w));
  const isValidItem = (it) =>
    it && typeof it.name === "string" && typeof it.msg === "string" && it.name !== "" && it.msg !== "";

  let items = [];
  let queue = [];
  let visible = false;
  let isReady = false; // sổ tix3 đã sẵn sàng nhận lời nhắn

  /* ---- Thiệp bay lên theo làn, không bao giờ chồng lên nhau ----
     - Các làn chia đều bề ngang khung, có khe hở giữa; thiệp nằm gọn trong làn của nó.
     - Mọi thiệp bay cùng một tốc độ (px/giây), nên thiệp sau không đuổi kịp thiệp trước.
     - Một làn chỉ nhận thiệp mới khi thiệp trước đã bay lên hết chiều cao của nó + khoảng cách.
     - Rê chuột vào khung (hoặc chạm trên điện thoại) để dừng lại đọc; rê ra / chạm lại để chạy tiếp. */
  const GUTTER = 14; // khe giữa hai làn (px)
  const GAP = 22; // khoảng cách dọc tối thiểu giữa hai thiệp trong một làn (px)
  const MIN_SPAWN_MS = 700; // giữa hai lần thả thiệp bất kỳ
  const speed = () => (innerWidth < 600 ? 32 : 40); // px/giây
  const laneCount = () => {
    const w = stage.clientWidth;
    return w < 340 ? 1 : w < 600 ? 2 : w < 1000 ? 3 : 4;
  };

  let lanes = []; // mỗi làn: thời điểm (performance.now) sẵn sàng nhận thiệp mới
  let anims = new Set();
  let tickTimer = null;
  let lastSpawn = -Infinity;
  let nextLane = 0;
  let paused = false; // đang dừng (người xem dừng để đọc, hoặc khung đã ra khỏi màn hình)
  let userPaused = false;
  let pausedAt = 0;
  let pendingMine = null; // lời nhắn vừa gửi: thả trước tiên

  function resetLanes() {
    anims.forEach((a) => a.cancel());
    anims.clear();
    stage.querySelectorAll(".wish").forEach((x) => x.remove());
    lanes = Array(laneCount()).fill(0);
    nextLane = 0;
  }

  function makeCard(it, mine) {
    const card = document.createElement("figure");
    card.className = "wish" + (mine ? " is-mine" : "");
    const quote = document.createElement("blockquote");
    const text = document.createElement("span");
    text.className = "wish__text";
    text.textContent = it.msg; // textContent: không chèn HTML từ lời nhắn
    quote.append(text);
    const caption = document.createElement("figcaption");
    const avatar = document.createElement("img");
    avatar.className = "wish__avatar";
    avatar.src = AVATAR_SRC;
    avatar.width = 28;
    avatar.height = 28;
    avatar.alt = "";
    avatar.decoding = "async";
    const name = document.createElement("span");
    name.textContent = it.name;
    caption.append(avatar, name);
    card.append(caption, quote); // tên + avatar ở trên, lời nhắn bên dưới
    return card;
  }

  function spawnIn(k, it, mine) {
    const n = lanes.length;
    const W = stage.clientWidth;
    const H = stage.clientHeight;
    const laneW = W / n;
    const cardW = Math.min(300, laneW - GUTTER);
    const card = makeCard(it, mine);
    card.style.setProperty("--w", `${cardW}px`);
    card.style.setProperty("--left", `${k * laneW + (laneW - cardW) / 2}px`);
    stage.appendChild(card);
    const h = card.offsetHeight;
    const v = speed();
    const dist = H + h;
    const sway = (k % 2 ? 1 : -1) * Math.min(6, GUTTER / 2 - 2); // đung đưa nhẹ, không lấn sang làn bên
    const anim = card.animate(
      [
        { transform: "translate3d(0, 0, 0)", opacity: 0 },
        { opacity: 1, offset: 0.06 },
        { transform: `translate3d(${sway}px, ${-dist / 2}px, 0)`, offset: 0.5 },
        { opacity: 1, offset: 0.94 },
        { transform: `translate3d(0, ${-dist}px, 0)`, opacity: 0 },
      ],
      { duration: (dist / v) * 1000, easing: "linear", fill: "forwards" },
    );
    if (paused) anim.pause();
    anims.add(anim);
    anim.onfinish = () => {
      anims.delete(anim);
      card.remove();
    };
    const now = performance.now();
    lanes[k] = now + ((h + GAP) / v) * 1000; // làn rảnh khi đáy thiệp đã lên cách mép dưới GAP px
    lastSpawn = now;
  }

  function freeLane(now) {
    const n = lanes.length;
    for (let i = 0; i < n; i++) {
      const k = (nextLane + i) % n;
      if (lanes[k] <= now) {
        nextLane = k + 1;
        return k;
      }
    }
    return -1;
  }

  function tick() {
    if (paused || !visible || reduceMotion) return;
    if (lanes.length !== laneCount()) resetLanes(); // đổi kích thước màn hình: xếp lại làn
    const now = performance.now();
    if (now - lastSpawn < MIN_SPAWN_MS) return;
    if (!pendingMine && !items.length) return;
    const k = freeLane(now);
    if (k < 0) return;
    if (pendingMine) {
      spawnIn(k, pendingMine, true);
      pendingMine = null;
      return;
    }
    if (!queue.length) queue = [...items].sort(() => Math.random() - 0.5);
    spawnIn(k, queue.shift(), false);
  }

  function start() {
    if (tickTimer || reduceMotion) return;
    if (!lanes.length) resetLanes();
    tickTimer = setInterval(tick, 250);
    tick();
  }

  function setPaused(on) {
    on = on || !visible; // ra khỏi màn hình thì luôn dừng
    if (on === paused) return;
    const now = performance.now();
    paused = on;
    if (on) {
      pausedAt = now;
      anims.forEach((a) => a.pause());
    } else {
      const d = now - pausedAt; // dời lịch các làn đúng bằng thời gian đã dừng
      lanes = lanes.map((t) => t + d);
      lastSpawn += d;
      anims.forEach((a) => a.play());
    }
    stage.classList.toggle("is-paused", userPaused);
  }

  // Dừng để đọc: rê chuột vào khung (máy tính) hoặc chạm vào khung (điện thoại)
  const touchFirst = matchMedia("(hover: none)").matches;
  const HINT_RUN = touchFirst ? "Chạm vào khung để dừng lại đọc" : "Rê chuột vào khung để dừng lại đọc";
  const HINT_STOP = touchFirst ? "Đang dừng, chạm lần nữa để chạy tiếp" : "Đang dừng để đọc";
  const hint = document.createElement("p");
  hint.className = "wishes__hint";
  hint.setAttribute("aria-live", "polite");
  hint.textContent = HINT_RUN;
  stage.after(hint);
  const userPause = (on) => {
    userPaused = on;
    setPaused(on);
    hint.textContent = on ? HINT_STOP : HINT_RUN;
    hint.classList.toggle("is-on", on);
  };
  stage.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") userPause(true); });
  stage.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") userPause(false); });
  stage.addEventListener("pointerup", (e) => { if (e.pointerType !== "mouse") userPause(!userPaused); });

  function renderStatic() {
    stage.classList.add("is-static");
    stage.querySelectorAll(".wish").forEach((x) => x.remove());
    [...items].slice(-STATIC_LIMIT).reverse().forEach((it) => stage.appendChild(makeCard(it)));
  }

  function setItems(list) {
    items = list.filter((it) => isValidItem(it) && !isBad(`${it.name} ${it.msg}`));
    empty.hidden = items.length > 0;
    if (reduceMotion) renderStatic();
    else if (visible) start();
  }

  // Ô nhập luôn gõ được; chỉ nút Gửi chờ đến khi sổ sẵn sàng
  function setReady(ready, message) {
    isReady = ready;
    send.disabled = !ready;
    if (message !== undefined) status.textContent = message;
  }

  function load(isFirst) {
    if (isFirst) setReady(false, TEXT.loading);
    fetch(`${GUESTBOOK_URL}?book=${BOOK}`)
      .then((r) => r.json())
      .then((d) => {
        if (!d || !d.ok || d.book !== BOOK) {
          setReady(false, TEXT.notReady); // script chưa có sổ tix3: không hiện lời chúc của sổ khác
          return;
        }
        if (isFirst) setReady(true, "");
        setItems(Array.isArray(d.items) ? d.items : []);
      })
      .catch(() => {
        if (isFirst) setReady(false, TEXT.loadFail);
      });
  }

  load(true);
  setInterval(() => {
    if (visible && isReady) load(false);
  }, RELOAD_MS);

  if ("IntersectionObserver" in window) {
    new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          visible = e.isIntersecting;
          if (visible) start();
          setPaused(userPaused); // ra khỏi màn hình: dừng; quay lại: chạy tiếp đúng chỗ
        }),
      { threshold: 0.15 },
    ).observe(stage);
  } else {
    visible = true;
  }

  // Cuộn mượt (trừ khi người xem chọn giảm chuyển động)
  const scrollBehavior = reduceMotion ? "auto" : "smooth";

  // Gợi ý "Gửi lời nhắn cho Bức Tường" ở cuối màn hình poster: ẩn khi poster đã cuộn khỏi phần lớn màn hình
  // Bong bóng lời mời của nút ảnh & clip: chỉ hiện khi poster còn chiếm phần lớn màn hình
  const fab = document.querySelector(".media-fab");
  const posterEl = document.querySelector(".stage");
  if (fab && posterEl && "IntersectionObserver" in window) {
    new IntersectionObserver(([e]) => fab.classList.toggle("is-quiet", e.intersectionRatio < 0.6), {
      threshold: [0, 0.6, 1],
    }).observe(posterEl);
  }

  const cue = document.getElementById("scrollCue");
  const posterStage = document.querySelector(".stage");
  const section = document.getElementById("guestbook");
  if (cue && posterStage && section) {
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(([e]) => cue.classList.toggle("is-hidden", e.intersectionRatio < 0.6), {
        threshold: [0, 0.6, 1],
      }).observe(posterStage);
    }
    cue.addEventListener("click", (e) => {
      e.preventDefault();
      cue.classList.add("is-hidden");
      section.scrollIntoView({ behavior: scrollBehavior, block: "start" });
    });
  }

  // "Viết lời nhắn của bạn": cuộn xuống ô nhập rồi đặt con trỏ vào ô tên
  const cta = document.querySelector(".wishes__cta");
  if (cta) {
    cta.addEventListener("click", (e) => {
      e.preventDefault();
      form.scrollIntoView({ behavior: scrollBehavior, block: "center" });
      nameEl.focus({ preventScroll: true });
    });
  }

  msgEl.addEventListener("input", () => {
    left.textContent = String(MAX_MSG - msgEl.value.length);
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!isReady) return; // phím Enter khi nút Gửi đang khoá
    const name = nameEl.value.trim();
    const msg = msgEl.value.trim();
    const hp = form.elements.hp.value;
    if (!name || !msg) {
      status.textContent = TEXT.missing;
      (name ? msgEl : nameEl).focus();
      return;
    }
    if (isBad(`${name} ${msg}`)) {
      status.textContent = TEXT.bad;
      msgEl.focus();
      return;
    }
    send.disabled = true;
    status.textContent = TEXT.sending;
    fetch(GUESTBOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" }, // text/plain: không cần preflight CORS
      body: JSON.stringify({ book: BOOK, name, msg, hp }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d && d.ok && d.book === BOOK) {
          const it = { name, msg, t: Date.now() };
          items = [...items, it];
          empty.hidden = true;
          if (reduceMotion) renderStatic();
          else {
            pendingMine = it; // thả vào làn rảnh sớm nhất, không chen lên thiệp khác
            userPause(false);
            start();
          }
          form.reset();
          left.textContent = String(MAX_MSG);
          status.textContent = TEXT.sent;
          return;
        }
        status.textContent =
          d && d.error === "bad" ? TEXT.bad : d && d.error === "slow" ? TEXT.slow : TEXT.sendFail;
      })
      .catch(() => {
        status.textContent = TEXT.offline;
      })
      .finally(() => {
        send.disabled = !isReady;
      });
  });
})();
