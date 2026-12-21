(function () {
"use strict";

var CFG = window.KASIBITES || {};
var RADIUS = 5000, MAXMEDIA = 4, MAXVIDEO = 20 * 1024 * 1024, BUCKET = "media";
var CATS = ["Street food", "Takeaway & kota", "Restaurant & café", "Bakery & sweets", "Drinks", "Spaza & groceries"];
var REASONS = ["Not a food business", "Offensive photos or video", "Wrong location", "Scam or fake", "Other"];
var EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "video/webm": "webm" };
var PATH_OK = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|mp4|webm)$/;

var $ = function (s) { return document.querySelector(s); };
function h(tag, attrs) {
  var e = document.createElement(tag);
  for (var k in (attrs || {})) {
    var v = attrs[k];
    if (k === "class") e.className = v;
    else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
  }
  for (var i = 2; i < arguments.length; i++) {
    var kids = [].concat(arguments[i]);
    for (var j = 0; j < kids.length; j++) {
      var c = kids[j];
      if (c == null || c === false) continue;
      e.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
  }
  return e;
}

/* ---------- setup check ---------- */
var configured = !!(window.supabase && /^https:\/\/[^ ]+$/.test(CFG.SUPABASE_URL || "") &&
  (CFG.SUPABASE_URL || "").indexOf("PASTE") < 0 && (CFG.SUPABASE_ANON_KEY || "").length > 20 &&
  (CFG.SUPABASE_ANON_KEY || "").indexOf("PASTE") < 0);
var sb = configured ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY) : null;

/* ---------- state ---------- */
var pos = null;                 // {lat,lng} from the phone, updated automatically
var locState = "finding";       // finding | ok | denied | unsupported | error
var watchId = null;
var list = [];                  // businesses within 5 km
var dataState = "idle";         // idle | loading | ok | error
var cat = "All", onlyOpen = true;
var user = null, listed = false, formLoaded = false;
var pin = null, media = [], toDelete = [], menu = [];
var MAXMENU = 12;
var reqN = 0, refreshTimer = null, chain = Promise.resolve();
var lastLivePush = 0, lastLivePt = null;
var isAdmin = false;

/* ---------- helpers ---------- */
function dist(a, b) {
  var R = 6371000, r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r;
  var x = Math.sin(dLa / 2) * Math.sin(dLa / 2) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) * Math.sin(dLo / 2);
  return 2 * R * Math.asin(Math.sqrt(x));
}
function fmtDist(m) { return m < 1000 ? Math.max(10, Math.round(m / 10) * 10) + " m" : (m / 1000).toFixed(1) + " km"; }
function ago(ts) {
  var s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago";
  return Math.round(s / 86400) + " days ago";
}
function mediaUrl(path) { return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl; }
function cleanMenu(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter(function (x) { return x && typeof x.n === "string" && x.n.trim() && typeof x.p === "number" && isFinite(x.p) && x.p >= 0 && x.p <= 99999; })
    .slice(0, MAXMENU).map(function (x) { return { n: x.n.trim().slice(0, 40), p: Math.round(x.p * 100) / 100 }; });
}
function fmtPrice(p) { return "R" + (p % 1 === 0 ? String(p) : p.toFixed(2)); }
function cleanRow(r) {
  if (!r || typeof r.name !== "string" || typeof r.lat !== "number" || typeof r.lng !== "number") return null;
  var m = Array.isArray(r.media) ? r.media.filter(function (x) { return x && PATH_OK.test(String(x.p)) && (x.t === "i" || x.t === "v"); }).slice(0, MAXMEDIA) : [];
  return {
    id: r.user_id, name: r.name.slice(0, 60), category: CATS.indexOf(r.category) >= 0 ? r.category : CATS[0],
    about: String(r.about || "").slice(0, 280), hours: String(r.hours || "").slice(0, 60), phone: String(r.phone || "").slice(0, 30),
    address: String(r.address || "").slice(0, 120),
    menu: cleanMenu(r.menu),
    open: !!r.is_open, live: !!r.is_live, approved: !!r.approved, media: m, lat: r.lat, lng: r.lng, updatedAt: Date.parse(r.updated_at) || 0
  };
}
function deviceId() {
  try {
    var d = localStorage.getItem("kb-dev");
    if (!d) { d = crypto.randomUUID(); localStorage.setItem("kb-dev", d); }
    return d;
  } catch (e) { return crypto.randomUUID(); }
}

/* ---------- automatic location ---------- */
function startLocation() {
  if (!navigator.geolocation) { locState = "unsupported"; renderFind(); return; }
  if (watchId != null) { try { navigator.geolocation.clearWatch(watchId); } catch (e) {} watchId = null; }
  locState = "finding"; renderFind();
  watchId = navigator.geolocation.watchPosition(function (p) {
    var np = { lat: p.coords.latitude, lng: p.coords.longitude };
    var moved = pos ? dist(pos, np) : 1e9;
    pos = np; locState = "ok";
    if (moved > 150) { renderFind(); refresh(); }
    else if (dataState === "idle") { refresh(); }
    livePush();
  }, function (err) {
    locState = err && err.code === 1 ? "denied" : "error";
    renderFind();
  }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
}

/* ---------- nearby businesses ---------- */
function refresh() {
  if (!sb || !pos) return;
  var n = ++reqN, here = pos;
  var dLat = RADIUS / 111320, dLng = RADIUS / (111320 * Math.max(0.2, Math.cos(here.lat * Math.PI / 180)));
  if (dataState !== "ok") { dataState = "loading"; renderFind(); }
  sb.from("businesses").select("*").eq("approved", true)
    .gte("lat", here.lat - dLat).lte("lat", here.lat + dLat)
    .gte("lng", here.lng - dLng).lte("lng", here.lng + dLng)
    .limit(300)
    .then(function (res) {
      if (n !== reqN) return;
      if (res.error) { dataState = "error"; renderFind(); return; }
      list = (res.data || []).map(cleanRow).filter(Boolean);
      var wasOk = dataState === "ok";
      dataState = "ok";
      if (wasOk && document.querySelector(".rep select")) return;   // don't redraw while someone is filling in a report
      renderFind();
    });
}
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(function () { refresh(); if (isAdmin && !$("#review").hidden) loadReview(); }, 600);
}

/* ---------- Find tab ---------- */
function renderChips() {
  var box = $("#chips"); box.textContent = "";
  ["All"].concat(CATS).forEach(function (c) {
    box.append(h("button", { type: "button", "aria-pressed": String(cat === c), onclick: function () { cat = c; renderChips(); renderFind(); } }, c === "All" ? "All food" : c));
  });
}
function gallery(b) {
  if (!b.media.length) return null;
  return h("div", { class: "gal", tabindex: "0", "aria-label": b.name + " photos and videos" }, b.media.map(function (m) {
    var src = mediaUrl(m.p);
    return m.t === "v" ? h("video", { src: src, controls: true, preload: "metadata", playsinline: true }) :
      h("img", { src: src, alt: b.name, loading: "lazy", onerror: function () { this.remove(); } });
  }));
}
function reportBox(b) {
  var box = h("div", { class: "rep" });
  var btn = h("button", { type: "button", class: "link small" }, "Report this listing");
  var msg = h("p", { class: "hint", role: "status" });
  btn.onclick = function () {
    btn.hidden = true;
    var sel = h("select", { "aria-label": "Reason for report" }, REASONS.map(function (r) { return h("option", { value: r }, r); }));
    var send = h("button", { type: "button", class: "ghost" }, "Send report");
    send.onclick = function () {
      send.disabled = true;
      sb.from("reports").insert({ business_id: b.id, reason: sel.value, reporter: deviceId() }).then(function (res) {
        if (res.error && res.error.code !== "23505") { msg.textContent = "Couldn't send. Try again."; send.disabled = false; return; }
        msg.textContent = res.error ? "You already reported this listing." : "Thanks. We'll review it.";
        sel.remove(); send.remove();
      });
    };
    box.prepend(sel, send);
  };
  box.append(btn, msg);
  return box;
}
function card(b) {
  var stale = b.live && b.updatedAt && (Date.now() - b.updatedAt > 30 * 60000);
  var facts = [];
  if (b.hours) facts.push(h("span", null, "Hours: " + b.hours));
  if (b.address) facts.push(h("span", null, "Address: " + b.address));
  if (b.phone) facts.push(h("span", null, "Phone: " + b.phone));
  if (b.live) facts.push(h("span", { class: stale ? "" : "live" }, stale ? "Last seen " + ago(b.updatedAt) : "Live location · " + ago(b.updatedAt)));
  return h("li", { class: "biz" + (b.open ? "" : " closed") },
    gallery(b),
    h("div", { class: "bhead" }, h("h3", null, b.name), h("span", { class: "pill " + (b.open ? "on" : "off") }, b.open ? "Open" : "Closed")),
    h("p", { class: "meta" }, b.category + " · " + fmtDist(b.d) + " away"),
    b.about ? h("p", { class: "about" }, b.about) : null,
    b.menu.length ? h("ul", { class: "menu" }, b.menu.map(function (i) { return h("li", null, h("span", null, i.n), h("b", null, fmtPrice(i.p))); })) : null,
    facts.length ? h("div", { class: "facts" }, facts) : null,
    h("div", { class: "acts" },
      h("a", { href: "https://www.google.com/maps/dir/?api=1&destination=" + b.lat + "," + b.lng, target: "_blank", rel: "noopener noreferrer" }, "Directions"),
      b.address ? h("a", { href: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(b.address), target: "_blank", rel: "noopener noreferrer" }, "View on Google Maps") : null),
    reportBox(b)
  );
}
function emptyCard(title, body, btn) {
  return h("li", { class: "card empty" }, h("strong", null, title), body, btn || null);
}
function renderFind() {
  var ul = $("#list"), note = $("#note"), where = $("#whereBar"), filters = $("#filters");
  ul.textContent = ""; note.hidden = true;
  where.hidden = true; filters.hidden = true;

  if (!configured) {
    ul.append(emptyCard("Kasibites isn't connected yet", "Add your Supabase details to config.js, then reload. The README explains each step."));
    return;
  }
  if (locState === "finding" && !pos) { note.hidden = false; note.textContent = "Finding where you are…"; return; }
  if (locState === "denied" && !pos) {
    ul.append(emptyCard("Turn on location", "Kasibites needs your location to show places within 5 km. Allow location for this app in your phone or browser settings, then tap Try again.",
      h("button", { class: "btn", type: "button", onclick: startLocation }, "Try again")));
    return;
  }
  if (locState === "unsupported" && !pos) { ul.append(emptyCard("Location isn't available", "This browser can't share your location. Try Chrome or Safari on your phone.")); return; }
  if (locState === "error" && !pos) {
    ul.append(emptyCard("Can't find you yet", "Check that your phone's location and data are on, then try again.", h("button", { class: "btn", type: "button", onclick: startLocation }, "Try again")));
    return;
  }

  where.hidden = false; filters.hidden = false;
  var src = $("#whereSrc"); src.textContent = "Live"; src.className = "tag on";
  if (dataState === "loading" || dataState === "idle") { note.hidden = false; note.textContent = "Looking for food near you…"; return; }
  if (dataState === "error") { note.hidden = false; note.textContent = "Can't load places. Check that your data or Wi-Fi is on."; }

  var all = list.map(function (b) { b.d = dist(pos, b); return b; }).filter(function (b) { return b.d <= RADIUS; });
  var l = all.filter(function (b) { return (cat === "All" || b.category === cat) && (!onlyOpen || b.open); }).sort(function (a, b) { return a.d - b.d; });
  if (!l.length) {
    if (!all.length) ul.append(emptyCard("No places within 5 km yet", "Food businesses that join Kasibites near you will show up here."));
    else ul.append(emptyCard("Nothing matches right now", onlyOpen ? "Nothing open in this category within 5 km. Try All food, or untick Open now only." : "No places in this category within 5 km."));
    return;
  }
  l.forEach(function (b) { ul.append(card(b)); });
}

/* ---------- My business ---------- */
function renderPin() {
  $("#pinText").textContent = pin ? "Spot saved at " + pin.lat.toFixed(5) + ", " + pin.lng.toFixed(5) : "No spot set yet. Tap Use where I am now.";
}
function renderMedia() {
  var g = $("#mediaGrid"); g.textContent = "";
  media.forEach(function (m, i) {
    var src = mediaUrl(m.p);
    g.append(h("div", { class: "mi" },
      m.t === "v" ? h("video", { src: src, muted: true, preload: "metadata", playsinline: true }) : h("img", { src: src, alt: "Photo " + (i + 1) }),
      h("button", { type: "button", "aria-label": "Remove file " + (i + 1), onclick: function () { removeMedia(i); } }, "Remove")));
  });
  $("#addLbl").hidden = media.length >= MAXMEDIA;
}
function removeMedia(i) {
  var m = media.splice(i, 1)[0]; if (m) toDelete.push(m.p);
  renderMedia(); if (listed) save(false);
}
function shrink(file) {
  return createImageBitmap(file).then(function (bm) {
    var s = Math.min(1, 1280 / Math.max(bm.width, bm.height)), c = document.createElement("canvas");
    c.width = Math.round(bm.width * s); c.height = Math.round(bm.height * s);
    c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height);
    return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error("enc")); }, "image/jpeg", 0.82); });
  });
}
async function addFiles(files) {
  var msg = $("#mediaMsg"), added = false;
  for (var i = 0; i < files.length; i++) {
    var f = files[i];
    if (media.length >= MAXMEDIA) { msg.textContent = "You can add up to " + MAXMEDIA + " files."; break; }
    msg.textContent = "Uploading " + (i + 1) + " of " + files.length + "…";
    try {
      var blob;
      if (f.type.indexOf("image/") === 0) {
        try { blob = await shrink(f); }
        catch (e) { if (EXT[f.type] && f.size <= MAXVIDEO) blob = f; else { msg.textContent = "Couldn't read that photo. Try a JPG or PNG."; continue; } }
      } else if (f.type === "video/mp4" || f.type === "video/webm") {
        if (f.size > MAXVIDEO) { msg.textContent = "That video is over 20 MB. Trim it and try again."; continue; }
        blob = f;
      } else { msg.textContent = "Use a photo, or an MP4 or WebM video."; continue; }
      var path = user.id + "/" + crypto.randomUUID() + "." + EXT[blob.type];
      var up = await sb.storage.from(BUCKET).upload(path, blob, { contentType: blob.type, cacheControl: "31536000", upsert: false });
      if (up.error) throw up.error;
      media.push({ p: path, t: blob.type.indexOf("video/") === 0 ? "v" : "i" });
      added = true; renderMedia();
    } catch (e) { msg.textContent = "Couldn't upload that file. Check your connection and try again."; }
  }
  $("#mediaIn").value = "";
  if (added) {
    msg.textContent = listed ? "Uploaded. Saving…" : "Uploaded. Tap Save listing to publish.";
    if (listed && collect(true)) save();
  }
}
function parsePrice(v) {
  var n = parseFloat(String(v).replace(",", ".").replace(/[^0-9.]/g, ""));
  return isFinite(n) && n >= 0 && n <= 99999 ? Math.round(n * 100) / 100 : null;
}
function readMenu(quiet) {
  var out = [];
  menu.forEach(function (i) {
    var n = i.n.trim(), p = parsePrice(i.p);
    if (n && p !== null) out.push({ n: n.slice(0, 40), p: p });
  });
  return out.slice(0, MAXMENU);
}
function renderMenu() {
  var box = $("#menuRows"); box.textContent = "";
  menu.forEach(function (it, i) {
    box.append(h("div", { class: "mrow" },
      h("input", { type: "text", maxlength: "40", placeholder: "Kota", "aria-label": "Item " + (i + 1) + " name", value: it.n, oninput: function (e) { it.n = e.target.value; } }),
      h("span", { class: "rand" }, "R"),
      h("input", { type: "text", inputmode: "decimal", maxlength: "8", placeholder: "35", "aria-label": "Item " + (i + 1) + " price in rand", value: it.p, oninput: function (e) { it.p = e.target.value; } }),
      h("button", { type: "button", class: "x", "aria-label": "Remove item " + (i + 1), onclick: function () { menu.splice(i, 1); renderMenu(); } }, "\u00d7")));
  });
  $("#addItem").hidden = menu.length >= MAXMENU;
}
function collect(quiet) {
  var name = $("#bName").value.trim();
  if (!name) { if (!quiet) $("#saveMsg").textContent = "Add your business name first."; return null; }
  if (!pin) { if (!quiet) $("#saveMsg").textContent = "Tap Use where I am now to set your spot."; return null; }
  if (!quiet) {
    var bad = menu.filter(function (i) { return i.n.trim() && parsePrice(i.p) === null; })[0];
    if (bad) { $("#saveMsg").textContent = "Add a price for " + bad.n.trim() + ", or remove it."; return null; }
  }
  return {
    user_id: user.id, name: name, category: $("#bCat").value, about: $("#bAbout").value.trim().slice(0, 280),
    hours: $("#bHours").value.trim().slice(0, 60), phone: $("#bPhone").value.trim().slice(0, 30),
    address: $("#bAddress").value.trim().slice(0, 120), menu: readMenu(quiet),
    is_open: $("#bOpen").checked, is_live: $("#bLive").checked, lat: pin.lat, lng: pin.lng, media: media.slice()
  };
}
function save(msg) {
  var d = collect(); if (!d) return Promise.resolve(false);
  chain = chain.then(function () { return sb.from("businesses").upsert(d, { onConflict: "user_id" }); }).then(function (res) {
    if (res.error) throw res.error;
    listed = true; $("#delBtn").hidden = false;
    var gone = toDelete.splice(0);
    if (gone.length) sb.storage.from(BUCKET).remove(gone).then(function () {}, function () {});
    if (msg !== false) $("#saveMsg").textContent = "Saved " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + ".";
    loadStatus();
    scheduleRefresh();
    return true;
  }).catch(function () {
    $("#saveMsg").textContent = "Couldn't save. Check your connection and try again."; return false;
  });
  return chain;
}
function livePush() {
  if (!user || !listed || !pos || !$("#bLive").checked) return;
  var moved = lastLivePt ? dist(lastLivePt, pos) : 1e9;
  if (moved < 30 && Date.now() - lastLivePush < 60000) return;
  lastLivePt = pos; lastLivePush = Date.now();
  pin = { lat: pos.lat, lng: pos.lng }; renderPin(); save(false);
}
function showApproval(ok) {
  var a = $("#approval"); a.hidden = false;
  a.textContent = ok
    ? "Approved. Customers within 5 km can see your listing."
    : "Waiting for approval. Customers can't see your listing until it is approved. Changing your name, photos, description, hours, phone, address or menu item names sends it for review again. Changing prices does not.";
}
function loadStatus() {
  if (!user) return;
  sb.from("businesses").select("approved").eq("user_id", user.id).maybeSingle().then(function (r) {
    if (r.data) showApproval(!!r.data.approved);
  });
}
function loadMine() {
  if (!user) return;
  sb.from("businesses").select("*").eq("user_id", user.id).maybeSingle().then(function (res) {
    if (res.error || !res.data || formLoaded) return;
    var b = cleanRow(res.data); if (!b) return;
    formLoaded = true; listed = true; $("#delBtn").hidden = false; showApproval(b.approved);
    $("#bName").value = b.name; $("#bCat").value = b.category; $("#bAbout").value = b.about;
    $("#bHours").value = b.hours; $("#bPhone").value = b.phone; $("#bAddress").value = b.address; menu = b.menu.map(function (i) { return { n: i.n, p: String(i.p) }; }); renderMenu(); $("#bOpen").checked = b.open; $("#bLive").checked = b.live;
    media = b.media.slice(); renderMedia();
    pin = { lat: b.lat, lng: b.lng }; renderPin();
  });
}
function renderMine() {
  var gate = $("#mineGate"), auth = $("#authForm"), form = $("#bizForm");
  gate.hidden = auth.hidden = form.hidden = true;
  if (!configured) { gate.hidden = false; gate.textContent = "Kasibites isn't connected yet. Add your Supabase details to config.js."; return; }
  if (!user) { auth.hidden = false; return; }
  form.hidden = false; $("#whoEmail").textContent = user.email || "Signed in"; renderMedia(); renderMenu(); renderPin();
}
function setSession(s) {
  var next = s && s.user ? s.user : null;
  var changed = (next && next.id) !== (user && user.id);
  if (changed) { formLoaded = false; listed = false; pin = null; media = []; toDelete = []; menu = []; renderMenu(); $("#delBtn").hidden = true; $("#approval").hidden = true; }
  user = next; renderMine();
  if (user) loadMine();
  if (changed) checkAdmin();
}

/* ---------- Review (admins only) ---------- */
function checkAdmin() {
  isAdmin = false; $("#tabReview").hidden = true;
  if (!$("#review").hidden) tab("find");
  if (!user) return;
  var id = user.id;
  sb.from("admins").select("user_id").eq("user_id", id).maybeSingle().then(function (r) {
    if (!user || user.id !== id) return;
    isAdmin = !!r.data; $("#tabReview").hidden = !isAdmin;
  });
}
function confirmBtn(label, fn) {
  var armed = null, b = h("button", { type: "button", class: "btn danger" }, label);
  b.onclick = function () {
    if (!armed) { b.textContent = "Tap again to confirm"; armed = setTimeout(function () { armed = null; b.textContent = label; }, 4000); return; }
    clearTimeout(armed); armed = null; b.textContent = label; fn();
  };
  return b;
}
function reviewDone(msg) { $("#revNote").hidden = !msg; $("#revNote").textContent = msg || ""; loadReview(); scheduleRefresh(); }
function adminAction(p, okMsg) {
  p.then(function (res) { if (res.error) throw res.error; reviewDone(okMsg); })
   .catch(function () { $("#revNote").hidden = false; $("#revNote").textContent = "That didn't work. Check your connection and try again."; });
}
function removeListing(b) {
  var paths = b.media.map(function (m) { return m.p; });
  return sb.from("businesses").delete().eq("user_id", b.id).then(function (res) {
    if (!res.error && paths.length) sb.storage.from(BUCKET).remove(paths).then(function () {}, function () {});
    return res;
  });
}
function adminCard(b, reps, mode) {
  var facts = [];
  if (b.hours) facts.push(h("span", null, "Hours: " + b.hours));
  if (b.address) facts.push(h("span", null, "Address: " + b.address));
  if (b.phone) facts.push(h("span", null, "Phone: " + b.phone));
  if (b.menu.length) facts.push(h("span", null, "Menu: " + b.menu.map(function (i) { return i.n + " " + fmtPrice(i.p); }).join(", ")));
  facts.push(h("span", null, "Spot: " + b.lat.toFixed(4) + ", " + b.lng.toFixed(4)));
  var why = {};
  reps.forEach(function (r) { why[r.reason] = (why[r.reason] || 0) + 1; });
  var whyText = Object.keys(why).map(function (k) { return k + (why[k] > 1 ? " (" + why[k] + ")" : ""); }).join(", ");
  var acts = h("div", { class: "actions" });
  if (mode === "pending") {
    acts.append(
      h("button", { type: "button", class: "btn", onclick: function () { adminAction(sb.from("businesses").update({ approved: true }).eq("user_id", b.id), "Approved " + b.name + "."); } }, "Approve"),
      confirmBtn("Remove", function () { adminAction(removeListing(b), "Removed " + b.name + "."); }));
  } else {
    acts.append(
      h("button", { type: "button", class: "ghost", onclick: function () { adminAction(sb.from("reports").delete().eq("business_id", b.id), "Dismissed reports for " + b.name + "."); } }, "Dismiss reports"),
      h("button", { type: "button", class: "ghost", onclick: function () { adminAction(sb.from("businesses").update({ approved: false }).eq("user_id", b.id), "Hidden " + b.name + " from customers."); } }, "Hide"),
      confirmBtn("Remove", function () { adminAction(removeListing(b), "Removed " + b.name + "."); }));
  }
  return h("li", { class: "biz" },
    gallery(b),
    h("div", { class: "bhead" }, h("h3", null, b.name), h("span", { class: "pill " + (b.approved ? "on" : "off") }, b.approved ? "Approved" : "Pending")),
    h("p", { class: "meta" }, b.category + " · updated " + ago(b.updatedAt)),
    b.about ? h("p", { class: "about" }, b.about) : null,
    h("div", { class: "facts" }, facts),
    reps.length ? h("p", { class: "err" }, reps.length + (reps.length === 1 ? " report: " : " reports: ") + whyText) : null,
    acts);
}
function loadReview() {
  if (!isAdmin) return;
  var pendQ = sb.from("businesses").select("*").eq("approved", false).order("updated_at", { ascending: false }).limit(50);
  var repQ = sb.from("reports").select("business_id,reason,created_at").order("created_at", { ascending: false }).limit(500);
  Promise.all([pendQ, repQ]).then(function (rs) {
    if (rs[0].error || rs[1].error) { $("#revNote").hidden = false; $("#revNote").textContent = "Can't load listings. Did you run the latest supabase-setup.sql?"; return; }
    var pend = (rs[0].data || []).map(cleanRow).filter(Boolean);
    var byBiz = {};
    (rs[1].data || []).forEach(function (r) { (byBiz[r.business_id] = byBiz[r.business_id] || []).push(r); });
    var ids = Object.keys(byBiz).slice(0, 50);
    var getRep = ids.length ? sb.from("businesses").select("*").in("user_id", ids) : Promise.resolve({ data: [] });
    return getRep.then(function (rr) {
      var rep = (rr.data || []).map(cleanRow).filter(Boolean).sort(function (a, b) { return byBiz[b.id].length - byBiz[a.id].length; });
      var pl = $("#pendList"), rl = $("#repList");
      pl.textContent = ""; rl.textContent = "";
      if (!pend.length) pl.append(emptyCard("Nothing waiting", "New listings will show up here."));
      pend.forEach(function (b) { pl.append(adminCard(b, byBiz[b.id] || [], "pending")); });
      if (!rep.length) rl.append(emptyCard("No reports", "Customer reports will show up here."));
      rep.forEach(function (b) { rl.append(adminCard(b, byBiz[b.id], "reported")); });
    });
  }).catch(function () { $("#revNote").hidden = false; $("#revNote").textContent = "Can't load listings. Check your connection."; });
}

/* ---------- wiring ---------- */
function tab(which) {
  [["find", "#tabFind"], ["mine", "#tabMine"], ["review", "#tabReview"]].forEach(function (t) {
    $("#" + t[0]).hidden = t[0] !== which;
    $(t[1]).setAttribute("aria-selected", String(t[0] === which));
  });
  if (which === "mine" && user && !pin && pos) { pin = { lat: pos.lat, lng: pos.lng }; renderPin(); }
  if (which === "review") loadReview();
  window.scrollTo(0, 0);
}
function authDo(kind) {
  var email = $("#aEmail").value.trim(), pass = $("#aPass").value, err = $("#authErr");
  err.textContent = "";
  if (!email || pass.length < 6) { err.textContent = "Enter your email and a password of at least 6 characters."; return; }
  var p = kind === "up" ? sb.auth.signUp({ email: email, password: pass }) : sb.auth.signInWithPassword({ email: email, password: pass });
  p.then(function (res) {
    if (res.error) { err.textContent = res.error.message; return; }
    if (kind === "up" && !res.data.session) err.textContent = "Check your email to confirm your account, then sign in.";
  }).catch(function () { err.textContent = "Couldn't reach Kasibites. Check your connection."; });
}
function init() {
  $("#tabFind").onclick = function () { tab("find"); };
  $("#tabMine").onclick = function () { tab("mine"); };
  $("#tabReview").onclick = function () { tab("review"); };
  $("#openOnly").onchange = function (e) { onlyOpen = e.target.checked; renderFind(); };
  CATS.forEach(function (c) { $("#bCat").append(h("option", { value: c }, c)); });
  renderChips(); renderMine(); renderFind();
  if (!configured) return;

  $("#authForm").addEventListener("submit", function (e) { e.preventDefault(); authDo("in"); });
  $("#signUp").onclick = function () { authDo("up"); };
  $("#signOut").onclick = function () { sb.auth.signOut(); };
  $("#mediaIn").addEventListener("change", function (e) { addFiles([].slice.call(e.target.files)); });
  $("#addItem").onclick = function () {
    if (menu.length >= MAXMENU) return;
    menu.push({ n: "", p: "" }); renderMenu();
    var rows = document.querySelectorAll("#menuRows .mrow"); var last = rows[rows.length - 1];
    if (last) last.querySelector("input").focus();
  };
  $("#pinHere").onclick = function () {
    if (!pos) { $("#saveMsg").textContent = "Waiting for your location. Make sure location is on."; return; }
    pin = { lat: pos.lat, lng: pos.lng }; renderPin(); $("#saveMsg").textContent = "Spot set to where you are. Tap Save listing.";
  };
  $("#bizForm").addEventListener("submit", function (e) { e.preventDefault(); $("#saveMsg").textContent = "Saving…"; save(); });
  $("#bOpen").onchange = function () { if (listed) save(); };
  $("#bLive").onchange = function (e) {
    if (e.target.checked) {
      if (!pin && pos) { pin = { lat: pos.lat, lng: pos.lng }; renderPin(); }
      if (!collect()) { e.target.checked = false; return; }
      lastLivePt = null; save(false);
      $("#liveMsg").textContent = "Sharing your live location. Customers see you move while Kasibites is open.";
    } else {
      $("#liveMsg").textContent = "Live location is off. Customers see your saved spot.";
      if (listed) save(false);
    }
  };
  var armed = null;
  $("#delBtn").onclick = function () {
    var b = $("#delBtn");
    if (!armed) { b.textContent = "Tap again to remove"; armed = setTimeout(function () { armed = null; b.textContent = "Remove listing"; }, 4000); return; }
    clearTimeout(armed); armed = null; b.textContent = "Remove listing";
    chain = chain.then(function () { return sb.from("businesses").delete().eq("user_id", user.id); }).then(function (res) {
      if (res.error) throw res.error;
      var paths = media.map(function (m) { return m.p; }).concat(toDelete);
      if (paths.length) sb.storage.from(BUCKET).remove(paths).then(function () {}, function () {});
      media = []; toDelete = []; menu = []; renderMenu(); renderMedia(); listed = false; formLoaded = false; b.hidden = true;
      $("#bLive").checked = false; $("#approval").hidden = true; $("#saveMsg").textContent = "Listing removed."; scheduleRefresh();
    }).catch(function () { $("#saveMsg").textContent = "Couldn't remove it. Try again."; });
  };

  sb.auth.getSession().then(function (r) { setSession(r.data && r.data.session); });
  sb.auth.onAuthStateChange(function (_e, s) { setSession(s); });
  sb.channel("kb-businesses").on("postgres_changes", { event: "*", schema: "public", table: "businesses" }, scheduleRefresh).subscribe();

  startLocation();
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) return;
    if (locState !== "ok") startLocation();
    refresh();
  });
  setInterval(function () { if (!document.hidden) { refresh(); } }, 45000);
}

init();

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  window.addEventListener("load", function () { navigator.serviceWorker.register("sw.js").catch(function () {}); });
}
})();
