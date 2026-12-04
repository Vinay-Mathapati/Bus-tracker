import { auth, db, haversine, fmtDistance, configIssue } from "./shared.js";
import { signInWithEmailAndPassword, signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { ref, get, set, update, onDisconnect, onValue, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";

const $ = id => document.getElementById(id);
const SEND_EVERY_MS = 3000;     // how often to push a location
const ARRIVE_FIXES = 3;         // consecutive in-radius fixes before auto-ending

let uid, bus, busId, watchId = null, wakeLock = null;
let lastSent = 0, insideCount = 0;
let tripActive = false, leftRadius = false;

/* ---------- auth ---------- */
$("loginBtn").onclick = async () => {
  $("loginMsg").textContent = "";
  try {
    await signInWithEmailAndPassword(auth, $("email").value.trim(), $("password").value);
  } catch (e) {
    $("loginMsg").textContent = "Sign-in failed. Check your email and password.";
  }
};
$("logoutBtn").onclick = async () => { await endTrip("signed-out"); await signOut(auth); };

const setupIssue = configIssue();
if (setupIssue) $("loginMsg").textContent = setupIssue;

onAuthStateChanged(auth, async user => {
  $("login").classList.toggle("hidden", !!user);
  $("panel").classList.toggle("hidden", !user);
  if (!user) return;
  uid = user.uid;
  await loadBuses();
});

async function loadBuses() {
  try {
    const assigned = (await get(ref(db, `drivers/${uid}/buses`))).val() || {};
    const ids = Object.keys(assigned).filter(k => assigned[k]);
    const sel = $("busSelect");
    sel.innerHTML = "";
    if (!ids.length) {
      $("tripMsg").textContent = "No bus is assigned to your account. Ask your admin.";
      $("startBtn").disabled = true;
      return;
    }
    // One round trip instead of one per bus.
    const buses = await Promise.all(ids.map(id =>
      get(ref(db, `buses/${id}`)).then(snap => [id, snap.val()]).catch(() => [id, null])));
    for (const [id, b] of buses) {
      const o = document.createElement("option");
      o.value = id; o.textContent = b ? b.name : id;
      sel.appendChild(o);
    }
    $("startBtn").disabled = false;
  } catch (e) {
    $("tripMsg").textContent = "Could not load your buses: " + e.message;
    $("startBtn").disabled = true;
  }
}

/* ---------- trip ---------- */
$("startBtn").onclick = async () => {
  try {
    busId = $("busSelect").value;
    bus = (await get(ref(db, `buses/${busId}`))).val();
    if (!bus) { $("tripMsg").textContent = "Bus details not found."; return; }
    if (!("geolocation" in navigator)) { $("tripMsg").textContent = "This device has no GPS."; return; }
  } catch (e) {
    $("tripMsg").textContent = "Could not read the bus details: " + e.message;
    return;
  }

  insideCount = 0; lastSent = 0; leftRadius = false;
  $("tripMsg").textContent = "";
  setUi(true);
  tripActive = true;

  // If the driver's phone drops offline, mark the bus offline automatically.
  armDisconnect();
  await requestWakeLock();

  watchId = navigator.geolocation.watchPosition(onFix, onGpsError, {
    enableHighAccuracy: true, maximumAge: 0, timeout: 15000
  });
};

$("stopBtn").onclick = () => endTrip("manual");

/** onDisconnect handlers belong to one connection, so re-arm after every reconnect. */
function armDisconnect() {
  if (!busId) return;
  onDisconnect(ref(db, `live/${busId}/status`)).set("offline").catch(() => {});
}

onValue(ref(db, ".info/connected"), snap => {
  if (snap.val() === true && tripActive && busId) armDisconnect();
});

async function requestWakeLock() {
  try {
    wakeLock = await navigator.wakeLock?.request("screen");
    wakeLock?.addEventListener("release", () => { wakeLock = null; });
  } catch { wakeLock = null; }
}

// Coming back from the lock screen: the lock was released silently, ask again.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && tripActive && !wakeLock) requestWakeLock();
});

async function onFix(pos) {
  const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
  const dist = haversine(here, bus.destination);
  const kmh = pos.coords.speed != null ? pos.coords.speed * 3.6 : 0;

  $("distance").textContent = fmtDistance(dist);
  $("speed").textContent = `${Math.round(kmh)} km/h`;

  const nowMs = Date.now();
  if (nowMs - lastSent >= SEND_EVERY_MS) {
    lastSent = nowMs;
    await set(ref(db, `live/${busId}`), {
      lat: here.lat, lng: here.lng,
      speed: pos.coords.speed ?? 0,
      heading: pos.coords.heading ?? 0,
      status: "active",
      ts: serverTimestamp()
    }).catch(e => ($("tripMsg").textContent = "Could not send location: " + e.message));
  }

  // Geofence: auto-end only once the bus has left the radius and come back,
  // so a trip that starts inside the destination circle does not end at once.
  const inRadius = dist <= (bus.radius || 100);
  if (!inRadius) { leftRadius = true; insideCount = 0; }
  else insideCount += 1;

  if (leftRadius && insideCount >= ARRIVE_FIXES) {
    await endTrip("arrived");
    $("tripMsg").textContent = `Trip ended automatically. You reached ${bus.destination.name}.`;
  }
}

function onGpsError(err) {
  $("tripMsg").textContent = err.code === 1
    ? "Location permission denied. Allow location for this site and try again."
    : "Waiting for a GPS signal…";
}

async function endTrip(reason) {
  if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  tripActive = false; insideCount = 0;
  try { await wakeLock?.release(); } catch {}
  wakeLock = null;
  if (busId) {
    await onDisconnect(ref(db, `live/${busId}/status`)).cancel().catch(() => {});
    await update(ref(db, `live/${busId}`), { status: "ended", reason, ts: serverTimestamp() }).catch(() => {});
  }
  setUi(false);
}

function setUi(active) {
  $("startBtn").classList.toggle("hidden", active);
  $("stopBtn").classList.toggle("hidden", !active);
  $("busSelect").disabled = active;
  const s = $("status");
  s.textContent = active ? "Sharing location" : "Not started";
  s.className = "chip" + (active ? " live" : "");
  if (!active) { $("distance").textContent = "—"; $("speed").textContent = "—"; }
}
