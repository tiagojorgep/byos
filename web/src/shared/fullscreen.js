// Fullscreen API wrapper with the webkit prefix used by Safari on iPad.
//
// Uses feature detection, never user-agent checks. iPhone browsers (Safari, Chrome and
// others, all WebKit) expose no element fullscreen, so isSupported() returns false there.
// Browsers only allow entering fullscreen from a user gesture (click, tap or key press).

export function isSupported(doc = document) {
  return Boolean(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
}

export function isActive(doc = document) {
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

export async function enter(element) {
  if (element.requestFullscreen) {
    await element.requestFullscreen({ navigationUI: 'hide' });
  } else if (element.webkitRequestFullscreen) {
    element.webkitRequestFullscreen();
  }
}

export async function exit(doc = document) {
  if (!isActive(doc)) return;
  if (doc.exitFullscreen) {
    await doc.exitFullscreen();
  } else if (doc.webkitExitFullscreen) {
    doc.webkitExitFullscreen();
  }
}

export function toggle(element, doc = document) {
  return isActive(doc) ? exit(doc) : enter(element);
}

export function onChange(callback, doc = document) {
  doc.addEventListener('fullscreenchange', callback);
  doc.addEventListener('webkitfullscreenchange', callback);
}
