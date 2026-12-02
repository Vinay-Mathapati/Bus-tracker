import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDatabase, ref, onValue } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig, GOOGLE_MAPS_API_KEY } from "./config.js";

const PLACEHOLDERS = ["YOUR_FIREBASE_API_KEY", "YOUR_PROJECT", "YOUR_APP_ID", "YOUR_GOOGLE_MAPS_API_KEY"];

let app = null, auth = null, db = null, initError = null;
try {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getDatabase(app);
} catch (e) {
  initError = e;
}
export { app, auth, db };

/** Returns a readable message when config.js is still unconfigured, else null. */
export function configIssue() {
  if (initError) return `Firebase could not start: ${initError.message}`;
  const blank = Object.entries(firebaseConfig)
    .filter(([, v]) => !v || PLACEHOLDERS.some(p => String(v).includes(p)))
    .map(([k]) => k);
  if (!GOOGLE_MAPS_API_KEY || PLACEHOLDERS.some(p => GOOGLE_MAPS_API_KEY.includes(p))) {
    blank.push("GOOGLE_MAPS_API_KEY");
  }
  if (!blank.length) return null;
  return `config.js is not set up yet: ${blank.join(", ")} still hold placeholder values. ` +
    "Copy the web app config from Firebase console → Project settings → Your apps → Web app into config.js, then reload.";
}

/* Server clock, so "x seconds ago" does not depend on the phone's clock. */
let serverOffset = 0;
if (db) {
  try {
    onValue(ref(db, ".info/serverTimeOffset"), snap => {
      serverOffset = Number(snap.val()) || 0;
    }, () => {});
  } catch { /* offset stays 0 */ }
}
/** Current time in server terms: Date.now() corrected by the server offset. */
export const now = () => Date.now() + serverOffset;

/** Great-circle distance in metres (haversine). */
export function haversine(a, b) {
  const R = 6371000, rad = d => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function fmtDistance(m) {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

let mapsPromise;
/** Loads the Google Maps JS API once and resolves with window.google.maps */
export function loadMaps() {
  if (mapsPromise) return mapsPromise;
  mapsPromise = new Promise((resolve, reject) => {
    window.__mapsReady = () => resolve(window.google.maps);
    const s = document.createElement("script");
    s.src = `https://maps.googleapis.com/maps/api/js?key=${GOOGLE_MAPS_API_KEY}&callback=__mapsReady&loading=async`;
    s.async = true;
    s.onerror = () => reject(new Error("Google Maps failed to load. Check the Maps key and its referrer restrictions."));
    document.head.appendChild(s);
  });
  return mapsPromise;
}
