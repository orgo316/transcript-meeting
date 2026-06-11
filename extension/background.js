const LOCAL_SERVICE_URL = "http://localhost:8765";
const NATIVE_HOST_NAME = "com.local_meeting_recorder.launcher";
const SERVICE_HEALTH_ALARM = "service-health-check";
const SERVICE_CHECK_INTERVAL_MINUTES = 15;
const AUTO_RESTART_AFTER_MS = 6 * 60 * 60 * 1000;
const ACTIVE_STATUSES = new Set(["starting", "recording", "stopping", "queued", "processing", "importing"]);

function scheduleServiceHealthCheck() {
  chrome.alarms.create(SERVICE_HEALTH_ALARM, {
    periodInMinutes: SERVICE_CHECK_INTERVAL_MINUTES
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 900) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function isLocalServiceRunning() {
  try {
    const response = await fetchWithTimeout(`${LOCAL_SERVICE_URL}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

function sendNativeMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, message, (response) => {
      const nativeError = chrome.runtime.lastError;
      if (nativeError) {
        reject(new Error(nativeError.message));
        return;
      }
      resolve(response);
    });
  });
}

async function hasActiveWork() {
  const stored = await chrome.storage.local.get(["isRecording", "lastStatus"]);
  if (stored.isRecording || ACTIVE_STATUSES.has(String(stored.lastStatus || "").toLowerCase())) {
    return true;
  }

  try {
    const response = await fetchWithTimeout(`${LOCAL_SERVICE_URL}/meetings`, {}, 1500);
    if (!response.ok) {
      return true;
    }
    const meetings = await response.json();
    return meetings.some((meeting) => ACTIVE_STATUSES.has(String(meeting.status || "").toLowerCase()));
  } catch {
    return true;
  }
}

async function maybeAutoRestartService() {
  if (!(await isLocalServiceRunning())) {
    return;
  }

  const now = Date.now();
  const stored = await chrome.storage.local.get(["lastServiceRestartAt"]);
  const lastRestartAt = Number(stored.lastServiceRestartAt || 0);

  if (!lastRestartAt) {
    await chrome.storage.local.set({ lastServiceRestartAt: now });
    return;
  }

  if (now - lastRestartAt < AUTO_RESTART_AFTER_MS) {
    return;
  }

  if (await hasActiveWork()) {
    return;
  }

  const response = await sendNativeMessage({ type: "restart_service" });
  if (response?.ok) {
    await chrome.storage.local.set({ lastServiceRestartAt: Date.now() });
  }
}

chrome.runtime.onInstalled.addListener(scheduleServiceHealthCheck);
chrome.runtime.onStartup.addListener(scheduleServiceHealthCheck);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SERVICE_HEALTH_ALARM) {
    maybeAutoRestartService().catch((error) => console.warn("Service auto-restart skipped", error));
  }
});

scheduleServiceHealthCheck();
