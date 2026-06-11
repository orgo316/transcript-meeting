const LOCAL_SERVICE_URL = "http://localhost:8765";
const NATIVE_HOST_NAME = "com.local_meeting_recorder.launcher";
const SERVICE_CHECK_TIMEOUT_MS = 900;

const recordingsContainer = document.getElementById("recordings");
const statusLine = document.getElementById("status");
const summary = document.getElementById("summary");
const refreshButton = document.getElementById("refreshButton");
const restartServiceButton = document.getElementById("restartServiceButton");
const checkUpdateButton = document.getElementById("checkUpdateButton");
const installUpdateButton = document.getElementById("installUpdateButton");
const gridButton = document.getElementById("gridButton");
const listButton = document.getElementById("listButton");
const serviceStatus = document.getElementById("serviceStatus");
const languageSelect = document.getElementById("language");
const mediaFileInput = document.getElementById("mediaFile");
const importButton = document.getElementById("importButton");
const importStatus = document.getElementById("importStatus");

let viewMode = "grid";
let serviceReady = false;
let importPollTimer = null;
let libraryRefreshTimer = null;
let availableUpdate = null;
const ACTIVE_STATUSES = new Set(["starting", "recording", "stopping", "queued", "processing", "importing"]);

function setStatus(message, isError = false) {
  statusLine.textContent = message;
  statusLine.classList.toggle("error", isError);
}

function setServiceStatus(status, isError = false) {
  serviceStatus.textContent = status;
  serviceStatus.classList.toggle("ready", !isError && status.toLowerCase() === "ready");
  serviceStatus.classList.toggle("error", isError);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = SERVICE_CHECK_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function checkLocalService() {
  try {
    const response = await fetchWithTimeout(`${LOCAL_SERVICE_URL}/health`);
    serviceReady = response.ok;
    setServiceStatus(serviceReady ? "Ready" : "Offline", !serviceReady);
    return serviceReady;
  } catch {
    serviceReady = false;
    setServiceStatus("Offline", true);
    return false;
  }
}

function sendNativeMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, message, (response) => {
      const nativeError = chrome.runtime.lastError;
      if (nativeError) {
        reject(new Error(`${nativeError.message}. Run Install Native Launcher.command once, then reload the extension.`));
        return;
      }
      resolve(response);
    });
  });
}

async function ensureLocalService() {
  if (await checkLocalService()) {
    return true;
  }

  setServiceStatus("Starting");
  const response = await sendNativeMessage({ type: "start_service" });
  if (!response?.ok) {
    setServiceStatus("Error", true);
    throw new Error(response?.error || "Could not start local service");
  }
  if (response.status === "started") {
    chrome.storage.local.set({ lastServiceRestartAt: Date.now() });
  }

  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (await checkLocalService()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  setServiceStatus("Error", true);
  throw new Error("Local service did not become ready");
}

function formatDate(value) {
  if (!value) {
    return "Unknown time";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString();
}

function formatEta(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) {
    return "estimating";
  }
  const totalSeconds = Math.max(0, Math.round(Number(seconds)));
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  if (minutes <= 0) {
    return `${remainingSeconds}s left`;
  }
  return `${minutes}m ${String(remainingSeconds).padStart(2, "0")}s left`;
}

function statusClass(status) {
  return `meeting-status ${String(status || "unknown").toLowerCase()}`;
}

function sourceLabel(meeting) {
  if (meeting.source_type === "upload") {
    return meeting.original_filename || "Uploaded media";
  }
  return meeting.source_url || "Recorded tab";
}

function friendlyError(message) {
  if (!message) {
    return "Transcription failed";
  }
  if (
    message.includes("Output file does not contain any stream") ||
    message.includes("No audio stream found")
  ) {
    return "No audio stream found in this media file. Choose a file with sound.";
  }
  return message;
}

function syncImportControls(isBusy = false) {
  const hasFile = mediaFileInput.files && mediaFileInput.files.length > 0;
  importButton.disabled = isBusy || !hasFile;
  mediaFileInput.disabled = isBusy;
  languageSelect.disabled = isBusy;
}

function openMeeting(id) {
  window.location.href = chrome.runtime.getURL(`transcript.html?id=${encodeURIComponent(id)}`);
}

function meetingProgress(meeting) {
  const progress = meeting.progress || {};
  if (meeting.status === "completed") {
    return { percent: 100, stage: "Completed", eta_seconds: 0 };
  }
  return {
    percent: Number(progress.percent || 0),
    stage: progress.stage || meeting.status || "Processing",
    eta_seconds: progress.eta_seconds,
  };
}

function renderProgress(meeting) {
  if (!["queued", "processing"].includes(meeting.status)) {
    return null;
  }

  const progress = meetingProgress(meeting);
  const wrap = document.createElement("div");
  wrap.className = "progress-wrap card-progress";

  const track = document.createElement("div");
  track.className = "progress-track";

  const fill = document.createElement("div");
  fill.className = "progress-fill";
  fill.style.width = `${Math.max(0, Math.min(100, progress.percent))}%`;

  const text = document.createElement("p");
  text.className = "progress-text";
  text.textContent = `${Math.round(progress.percent)}% · ${progress.stage} · ${formatEta(progress.eta_seconds)}`;

  track.append(fill);
  wrap.append(track, text);
  return wrap;
}

function syncLibraryRefresh(meetings) {
  const hasActive = meetings.some((meeting) => ["queued", "processing"].includes(meeting.status));
  if (hasActive && !libraryRefreshTimer) {
    libraryRefreshTimer = setInterval(loadMeetings, 3000);
  }
  if (!hasActive && libraryRefreshTimer) {
    clearInterval(libraryRefreshTimer);
    libraryRefreshTimer = null;
  }
}

function renderMeetings(meetings) {
  recordingsContainer.className = viewMode === "grid" ? "recordings-grid" : "recordings-list";
  recordingsContainer.textContent = "";
  summary.textContent = `${meetings.length} local item${meetings.length === 1 ? "" : "s"}`;
  syncLibraryRefresh(meetings);

  if (meetings.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No local recordings or imported media yet.";
    recordingsContainer.append(empty);
    return;
  }

  for (const meeting of meetings) {
    const card = document.createElement("article");
    card.className = "recording-card";
    card.tabIndex = 0;

    const title = document.createElement("h2");
    title.textContent = meeting.title || "Meeting";

    const status = document.createElement("span");
    status.className = statusClass(meeting.status);
    status.textContent = meeting.status || "unknown";

    const date = document.createElement("p");
    date.className = "muted";
    date.textContent = formatDate(meeting.started_at || meeting.updated_at);

    const source = document.createElement("p");
    source.className = "source-url";
    source.textContent = sourceLabel(meeting);

    const updated = document.createElement("p");
    updated.className = "muted";
    updated.textContent = meeting.updated_at ? `Updated ${formatDate(meeting.updated_at)}` : "";

    const actions = document.createElement("div");
    actions.className = "card-actions";

    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.textContent = "Open";
    openButton.addEventListener("click", (event) => {
      event.stopPropagation();
      openMeeting(meeting.id);
    });

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "secondary-button danger-button";
    deleteButton.textContent = "Delete";
    deleteButton.addEventListener("click", (event) => {
      event.stopPropagation();
      deleteMeeting(meeting);
    });

    actions.append(openButton, deleteButton);
    const progress = renderProgress(meeting);
    card.append(title, status, date, source, updated);
    if (progress) {
      card.append(progress);
    }
    card.append(actions);

    card.addEventListener("click", () => openMeeting(meeting.id));
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openMeeting(meeting.id);
      }
    });

    recordingsContainer.append(card);
  }
}

async function deleteMeeting(meeting) {
  const title = meeting.title || "this recording";
  if (!window.confirm(`Delete "${title}" and all local files?`)) {
    return;
  }

  try {
    await ensureLocalService();
    const response = await fetch(`${LOCAL_SERVICE_URL}/meetings/${encodeURIComponent(meeting.id)}`, {
      method: "DELETE"
    });
    if (!response.ok) {
      const message = await response.text();
      throw new Error(message || "Could not delete recording");
    }
    setStatus("");
    await loadMeetings();
  } catch (error) {
    console.error("errors", error);
    setStatus(error.message, true);
  }
}

async function loadMeetings() {
  try {
    setStatus("");
    await ensureLocalService();
    const response = await fetch(`${LOCAL_SERVICE_URL}/meetings`);
    if (!response.ok) {
      throw new Error("Local service is not running. Start the local Python service on http://localhost:8765");
    }
    const meetings = await response.json();
    renderMeetings(meetings);
  } catch (error) {
    console.error("errors", error);
    summary.textContent = "Could not load recordings";
    setStatus(error.message, true);
    recordingsContainer.textContent = "";
  }
}

function startImportPolling(id) {
  if (importPollTimer) {
    clearInterval(importPollTimer);
  }

  const poll = async () => {
    try {
      await ensureLocalService();
      const response = await fetch(`${LOCAL_SERVICE_URL}/meetings/${id}/status`);
      if (!response.ok) {
        throw new Error("Could not load transcription status");
      }
      const data = await response.json();
      const eta = data.eta_seconds === null || data.eta_seconds === undefined ? "" : ` · ${formatEta(data.eta_seconds)}`;
      setStatus(`Status: ${data.status} · ${Math.round(Number(data.progress_percent || 0))}%${eta}`);
      await loadMeetings();

      if (data.status === "completed") {
        clearInterval(importPollTimer);
        importPollTimer = null;
        openMeeting(id);
      }

      if (data.status === "failed") {
        clearInterval(importPollTimer);
        importPollTimer = null;
        setStatus(friendlyError(data.error), true);
        syncImportControls(false);
      }
    } catch (error) {
      console.error("errors", error);
      clearInterval(importPollTimer);
      importPollTimer = null;
      setStatus(friendlyError(error.message), true);
      syncImportControls(false);
    }
  };

  poll();
  importPollTimer = setInterval(poll, 3000);
}

async function uploadMediaFile() {
  const file = mediaFileInput.files?.[0];
  if (!file) {
    return;
  }

  try {
    syncImportControls(true);
    setStatus("Uploading media...");
    importStatus.textContent = file.name;
    await ensureLocalService();

    const form = new FormData();
    form.append("file", file, file.name);
    form.append("language", languageSelect.value);
    form.append("pageTitle", file.name.replace(/\.[^.]+$/, "") || file.name);
    form.append("pageUrl", "");
    form.append("startedAt", new Date(file.lastModified || Date.now()).toISOString());
    form.append("endedAt", "");
    form.append("sourceType", "upload");

    const response = await fetch(`${LOCAL_SERVICE_URL}/meetings`, {
      method: "POST",
      body: form
    });
    if (!response.ok) {
      const message = await response.text();
      throw new Error(message || "Media upload failed");
    }

    const data = await response.json();
    setStatus("Status: queued");
    loadMeetings();
    startImportPolling(data.id);
  } catch (error) {
    console.error("errors", error);
    setStatus(friendlyError(error.message), true);
    syncImportControls(false);
  }
}

function setViewMode(nextMode) {
  viewMode = nextMode;
  gridButton.classList.toggle("active", viewMode === "grid");
  listButton.classList.toggle("active", viewMode === "list");
  loadMeetings();
}

async function hasActiveWork() {
  const stored = await chrome.storage.local.get(["isRecording", "lastStatus"]);
  if (stored.isRecording || ACTIVE_STATUSES.has(String(stored.lastStatus || "").toLowerCase())) {
    return true;
  }

  const response = await fetch(`${LOCAL_SERVICE_URL}/meetings`);
  if (!response.ok) {
    return true;
  }
  const meetings = await response.json();
  return meetings.some((meeting) => ACTIVE_STATUSES.has(String(meeting.status || "").toLowerCase()));
}

async function restartService() {
  try {
    setStatus("Restarting service...");
    restartServiceButton.disabled = true;

    await ensureLocalService();
    if (await hasActiveWork()) {
      const shouldRestart = window.confirm("A recording or transcription appears active. Restarting can interrupt it. Restart anyway?");
      if (!shouldRestart) {
        setStatus("");
        return;
      }
    }

    const response = await sendNativeMessage({ type: "restart_service" });
    if (!response?.ok) {
      throw new Error(response?.error || "Could not restart local service");
    }

    await chrome.storage.local.set({ lastServiceRestartAt: Date.now() });
    setServiceStatus("Ready");
    setStatus("Service restarted.");
    await loadMeetings();
  } catch (error) {
    console.error("errors", error);
    setStatus(error.message, true);
  } finally {
    restartServiceButton.disabled = false;
  }
}

async function checkForUpdate() {
  try {
    setStatus("Checking for updates...");
    checkUpdateButton.disabled = true;
    await ensureLocalService();

    const response = await sendNativeMessage({ type: "check_update" });
    if (!response?.ok) {
      throw new Error(response?.error || "Could not check for updates");
    }

    if (!response.configured) {
      availableUpdate = null;
      installUpdateButton.hidden = true;
      setStatus(response.error || "Update URL is not configured.", true);
      return;
    }

    if (!response.update_available) {
      availableUpdate = null;
      installUpdateButton.hidden = true;
      setStatus(`Up to date: ${response.current_version}`);
      return;
    }

    availableUpdate = response;
    installUpdateButton.hidden = false;
    setStatus(`Update available: ${response.current_version} -> ${response.latest_version}. ${response.notes || ""}`);
  } catch (error) {
    console.error("errors", error);
    setStatus(error.message, true);
  } finally {
    checkUpdateButton.disabled = false;
  }
}

async function installUpdate() {
  try {
    if (await hasActiveWork()) {
      const shouldInstall = window.confirm("A recording or transcription appears active. Updating can interrupt it. Install anyway?");
      if (!shouldInstall) {
        return;
      }
    }

    const targetVersion = availableUpdate?.latest_version || "latest";
    const shouldContinue = window.confirm(`Install update ${targetVersion}? The app files will be backed up first.`);
    if (!shouldContinue) {
      return;
    }

    setStatus("Installing update...");
    installUpdateButton.disabled = true;
    checkUpdateButton.disabled = true;
    const response = await sendNativeMessage({ type: "install_update" });
    if (!response?.ok) {
      throw new Error(response?.error || "Could not install update");
    }

    await chrome.storage.local.set({ lastServiceRestartAt: Date.now() });
    setStatus(`Updated to ${response.version || targetVersion}. Reload the extension in chrome://extensions.`);
    installUpdateButton.hidden = true;
  } catch (error) {
    console.error("errors", error);
    setStatus(error.message, true);
  } finally {
    installUpdateButton.disabled = false;
    checkUpdateButton.disabled = false;
  }
}

refreshButton.addEventListener("click", loadMeetings);
restartServiceButton.addEventListener("click", restartService);
checkUpdateButton.addEventListener("click", checkForUpdate);
installUpdateButton.addEventListener("click", installUpdate);
gridButton.addEventListener("click", () => setViewMode("grid"));
listButton.addEventListener("click", () => setViewMode("list"));
mediaFileInput.addEventListener("change", () => {
  importStatus.textContent = mediaFileInput.files?.[0]?.name || "";
  syncImportControls(false);
});
importButton.addEventListener("click", uploadMediaFile);

loadMeetings();
