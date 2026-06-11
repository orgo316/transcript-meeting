const LOCAL_SERVICE_URL = "http://localhost:8765";
const NATIVE_HOST_NAME = "com.local_meeting_recorder.launcher";
const SERVICE_CHECK_TIMEOUT_MS = 900;

const startButton = document.getElementById("startButton");
const stopButton = document.getElementById("stopButton");
const recordingsButton = document.getElementById("recordingsButton");
const languageSelect = document.getElementById("language");
const serviceStatus = document.getElementById("serviceStatus");
const mediaFileInput = document.getElementById("mediaFile");
const importButton = document.getElementById("importButton");
const importStatus = document.getElementById("importStatus");
const statusPanel = document.getElementById("statusPanel");
const statusLine = document.getElementById("status");
const statusDot = document.getElementById("statusDot");
const elapsedTime = document.getElementById("elapsedTime");
const statusDetail = document.getElementById("statusDetail");
const progressWrap = document.getElementById("progressWrap");
const progressFill = document.getElementById("progressFill");
const progressText = document.getElementById("progressText");

let pollTimer = null;
let elapsedTimer = null;
let recordingStartedAt = null;
let currentStatus = "idle";
let startToken = 0;
let serviceReady = false;

function setServiceStatus(status, isError = false) {
  if (!serviceStatus) {
    return;
  }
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
    if (!chrome.runtime?.sendNativeMessage) {
      reject(new Error("Native launcher is unavailable in this Chrome context"));
      return;
    }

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
    const message = response?.error || "Could not start local service";
    setServiceStatus("Error", true);
    throw new Error(message);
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

function formatElapsed(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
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

function setProgress(progress) {
  if (!progressWrap || !progressFill || !progressText) {
    return;
  }

  if (!progress || !["queued", "processing"].includes(currentStatus)) {
    progressWrap.hidden = true;
    progressFill.style.width = "0%";
    progressText.textContent = "";
    return;
  }

  const percent = Math.max(0, Math.min(100, Number(progress.percent ?? progress.progress_percent ?? 0)));
  const stage = progress.stage ?? progress.progress_stage ?? "Processing";
  const eta = progress.eta_seconds;
  progressWrap.hidden = false;
  progressFill.style.width = `${percent}%`;
  progressText.textContent = `${Math.round(percent)}% · ${stage} · ${formatEta(eta)}`;
}

function stopElapsedTimer() {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function updateElapsed() {
  if (!elapsedTime) {
    return;
  }

  if (!recordingStartedAt) {
    elapsedTime.textContent = "00:00";
    return;
  }

  elapsedTime.textContent = formatElapsed(Date.now() - recordingStartedAt);
}

function startElapsedTimer(startedAt = Date.now()) {
  recordingStartedAt = startedAt;
  updateElapsed();
  stopElapsedTimer();
  elapsedTimer = setInterval(updateElapsed, 1000);
}

function statusDetailFor(status, isError = false) {
  if (isError) {
    return status;
  }

  const normalized = status.toLowerCase();
  if (normalized === "idle") {
    return "Ready to record the active tab.";
  }
  if (normalized === "starting") {
    return "Requesting microphone and tab capture permissions.";
  }
  if (normalized === "recording") {
    return "Recording tab video, tab audio, and microphone.";
  }
  if (normalized === "stopping") {
    return "Stopping recorder and preparing meeting.webm.";
  }
  if (normalized === "queued") {
    return "Queued for local transcription.";
  }
  if (normalized === "importing") {
    return "Uploading media file for local transcription.";
  }
  if (normalized === "processing") {
    return "Waiting for local transcription.";
  }
  if (normalized === "completed") {
    return "Transcription completed. Opening transcript page.";
  }
  return status;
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

function setStatus(status, isError = false) {
  if (!statusLine) {
    return;
  }
  const normalized = status.toLowerCase();
  currentStatus = normalized;
  statusLine.textContent = isError ? "Error" : status.charAt(0).toUpperCase() + status.slice(1);
  statusPanel.classList.toggle("error", isError);
  statusPanel.classList.toggle("recording", normalized === "recording");
  statusPanel.classList.toggle("processing", normalized === "processing");
  statusDot.classList.toggle("active", normalized === "recording");
  statusDetail.textContent = statusDetailFor(status, isError);

  if (normalized !== "recording") {
    stopElapsedTimer();
    if (normalized === "idle" || normalized === "completed" || isError) {
      recordingStartedAt = null;
      updateElapsed();
    }
  }
  if (!["queued", "processing"].includes(normalized)) {
    setProgress(null);
  }
  syncImportControls();
}

function setRecordingControls(isRecording, canCancel = false) {
  const busy = isRecording || canCancel;
  if (startButton) {
    startButton.disabled = busy;
  }
  if (stopButton) {
    stopButton.disabled = !busy;
    stopButton.textContent = canCancel && !isRecording ? "Cancel / Reset" : "Stop Recording";
  }
  if (languageSelect) {
    languageSelect.disabled = busy;
  }
  if (mediaFileInput) {
    mediaFileInput.disabled = busy;
  }
  syncImportControls();
}

function syncImportControls() {
  if (!importButton || !mediaFileInput) {
    return;
  }
  const hasFile = mediaFileInput.files && mediaFileInput.files.length > 0;
  const busy = ["starting", "recording", "stopping", "processing", "queued", "importing"].includes(currentStatus);
  importButton.disabled = !hasFile || busy;
}

function setUploadBusy(isBusy) {
  if (startButton) {
    startButton.disabled = isBusy;
  }
  if (stopButton) {
    stopButton.disabled = true;
  }
  if (languageSelect) {
    languageSelect.disabled = isBusy;
  }
  if (mediaFileInput) {
    mediaFileInput.disabled = isBusy;
  }
  syncImportControls();
}

function setBadge(status) {
  if (!chrome.action) {
    return;
  }

  if (status === "recording") {
    chrome.action.setBadgeText({ text: "REC" });
    chrome.action.setBadgeBackgroundColor({ color: "#d92d20" });
    chrome.action.setTitle({ title: "Meeting Recorder: recording" });
    return;
  }

  if (status === "processing") {
    chrome.action.setBadgeText({ text: "..." });
    chrome.action.setBadgeBackgroundColor({ color: "#165dff" });
    chrome.action.setTitle({ title: "Meeting Recorder: processing" });
    return;
  }

  chrome.action.setBadgeText({ text: "" });
  chrome.action.setTitle({ title: "Meeting Recorder" });
}

function persistStatus(status, isRecording = false, lastMeetingId = undefined, startedAt = undefined) {
  const data = { lastStatus: status, isRecording };
  if (lastMeetingId) {
    data.lastMeetingId = lastMeetingId;
  }
  if (startedAt) {
    data.recordingStartedAt = startedAt;
  }
  if (status !== "recording") {
    data.recordingStartedAt = null;
  }
  chrome.storage.local.set(data);
}

function applyRecordingState(startedAtIso) {
  const parsedStartedAt = startedAtIso ? new Date(startedAtIso).getTime() : Date.now();
  setStatus("recording");
  setRecordingControls(true);
  startElapsedTimer(Number.isFinite(parsedStartedAt) ? parsedStartedAt : Date.now());
  persistStatus("recording", true, undefined, new Date(recordingStartedAt).toISOString());
  setBadge("recording");
}

function applyIdleState(detail = "idle") {
  setStatus(detail);
  setRecordingControls(false);
  persistStatus(detail, false);
  setBadge("idle");
  clearPendingRecording();
}

function savePendingRecording(metadata) {
  chrome.storage.local.set({
    pendingRecording: {
      language: languageSelect.value,
      metadata,
      createdAt: new Date().toISOString()
    }
  });
}

function clearPendingRecording() {
  chrome.storage.local.remove("pendingRecording");
}

async function getActiveTabMetadata() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return {
    tabId: tab?.id,
    pageTitle: tab?.title || "",
    pageUrl: tab?.url || ""
  };
}

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL("offscreen.html");

  if (chrome.runtime.getContexts) {
    const existingContexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl]
    });
    if (existingContexts.length > 0) {
      return;
    }
  }

  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["USER_MEDIA", "DISPLAY_MEDIA"],
      justification: "Record the selected meeting tab and microphone audio."
    });
  } catch (error) {
    console.warn("DISPLAY_MEDIA offscreen reason failed, retrying with USER_MEDIA", error);
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["USER_MEDIA"],
      justification: "Record the selected meeting tab and microphone audio."
    });
  }
}

function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
}

async function resetOffscreenRecording() {
  await ensureOffscreenDocument();
  await sendMessage({
    target: "offscreen",
    type: "RESET_RECORDING"
  }).catch(() => {});
}

async function syncOffscreenState() {
  try {
    await ensureOffscreenDocument();
    const state = await sendMessage({
      target: "offscreen",
      type: "GET_RECORDING_STATE"
    });

    if (state?.isRecording) {
      applyRecordingState(state.startedAt);
      return true;
    }

    if (currentStatus === "starting" || currentStatus === "stopping") {
      applyIdleState("idle");
    }
    return false;
  } catch (error) {
    console.warn("Could not sync offscreen state", error);
    return false;
  }
}

function describeMicrophoneError(error) {
  const details = {
    name: error?.name,
    message: error?.message,
    constraint: error?.constraint
  };
  console.error(`microphone permission error ${JSON.stringify(details)}`);

  if (!navigator.mediaDevices?.getUserMedia) {
    return "microphone API is unavailable in this Chrome context";
  }
  if (error?.name === "NotFoundError" || error?.name === "DevicesNotFoundError") {
    return "microphone not found. Connect or enable a microphone in system settings";
  }
  if (error?.name === "NotReadableError" || error?.name === "TrackStartError") {
    return "microphone is busy or blocked by the operating system";
  }
  if (error?.name === "SecurityError") {
    return "microphone blocked by Chrome security settings";
  }
  if (error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError") {
    return "microphone permission denied. Enable Chrome in macOS Microphone settings and allow this extension in Chrome site settings";
  }
  return error?.message || "microphone permission denied";
}

function openMicrophonePermissionPage() {
  chrome.tabs.create({
    url: chrome.runtime.getURL("mic-permission.html")
  });
}

async function requestMicrophonePermission() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("microphone API is unavailable in this Chrome context");
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    throw new Error(describeMicrophoneError(error));
  } finally {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
    }
  }
}

async function startRecording() {
  let metadata = null;
  const token = ++startToken;
  try {
    console.log("start recording");
    setStatus("starting");
    persistStatus("starting", true);
    setBadge("idle");
    setRecordingControls(false, true);

    await ensureLocalService();
    if (token !== startToken) {
      throw new Error("Recording start cancelled");
    }

    metadata = await getActiveTabMetadata();
    if (!metadata.tabId) {
      throw new Error("tab capture failed");
    }
    savePendingRecording(metadata);

    await requestMicrophonePermission().catch((error) => {
      console.warn("microphone preflight failed, continuing with available tab audio", error);
      openMicrophonePermissionPage();
    });
    if (token !== startToken) {
      throw new Error("Recording start cancelled");
    }
    await ensureOffscreenDocument();
    if (token !== startToken) {
      throw new Error("Recording start cancelled");
    }
    await resetOffscreenRecording();
    if (token !== startToken) {
      throw new Error("Recording start cancelled");
    }

    const streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: metadata.tabId
    });
    if (token !== startToken) {
      throw new Error("Recording start cancelled");
    }

    const response = await sendMessage({
      target: "offscreen",
      type: "START_RECORDING",
      language: languageSelect.value,
      streamId,
      metadata
    });

    if (!response?.ok) {
      throw new Error(response?.error || "Could not start recording");
    }
    if (token !== startToken) {
      await resetOffscreenRecording().catch(() => {});
      throw new Error("Recording start cancelled");
    }

    applyRecordingState(response.startedAt);
    clearPendingRecording();
  } catch (error) {
    console.error("errors", error);
    await resetOffscreenRecording().catch(() => {});
    if (error.message === "Recording start cancelled") {
      applyIdleState("idle");
      return;
    }
    setStatus(error.message, true);
    persistStatus(error.message, false);
    setRecordingControls(false);
    if (metadata && error.message.includes("microphone")) {
      savePendingRecording(metadata);
      openMicrophonePermissionPage();
    }
  }
}

async function stopRecording() {
  try {
    startToken++;
    const state = await sendMessage({
      target: "offscreen",
      type: "GET_RECORDING_STATE"
    }).catch(() => null);

    if (!state?.isRecording) {
      await resetOffscreenRecording().catch(() => {});
      applyIdleState("idle");
      return;
    }

    await ensureLocalService();

    setStatus("stopping");
    persistStatus("stopping", true);
    setBadge("processing");
    setRecordingControls(false, true);

    const response = await sendMessage({
      target: "offscreen",
      type: "STOP_RECORDING"
    });

    if (!response?.ok) {
      throw new Error(response?.error || "Could not stop recording");
    }

    setStatus("processing");
    persistStatus("processing", false, response.id);
    setBadge("processing");
    setRecordingControls(false);
    startPolling(response.id);
  } catch (error) {
    console.error("errors", error);
    await resetOffscreenRecording().catch(() => {});
    setStatus(error.message, true);
    persistStatus(error.message, false);
    setRecordingControls(false);
  }
}

function startPolling(id) {
  if (pollTimer) {
    clearInterval(pollTimer);
  }

  const poll = async () => {
    try {
      const response = await fetch(`${LOCAL_SERVICE_URL}/meetings/${id}/status`);
      if (!response.ok) {
        throw new Error("Local service is not running. Start the local Python service on http://localhost:8765");
      }

      const data = await response.json();
      setStatus(data.status);
      setProgress(data);
      chrome.storage.local.set({ lastStatus: data.status, isRecording: false });

      if (data.status === "completed") {
        console.log("transcription completed");
        clearInterval(pollTimer);
        pollTimer = null;
        setBadge("idle");
        setRecordingControls(false);
        chrome.tabs.create({ url: chrome.runtime.getURL(`transcript.html?id=${encodeURIComponent(id)}`) });
      }

      if (data.status === "failed") {
        clearInterval(pollTimer);
        pollTimer = null;
        const message = friendlyError(data.error);
        setStatus(message, true);
        persistStatus(message, false);
        setBadge("idle");
        setRecordingControls(false);
      }
    } catch (error) {
      console.error("errors", error);
      clearInterval(pollTimer);
      pollTimer = null;
      const message = friendlyError(error.message);
      setStatus(message, true);
      persistStatus(message, false);
      setBadge("idle");
      setRecordingControls(false);
    }
  };

  poll();
  pollTimer = setInterval(poll, 3000);
}

async function uploadMediaFile() {
  const file = mediaFileInput?.files?.[0];
  if (!file) {
    return;
  }

  try {
    setStatus("importing");
    if (importStatus) {
      importStatus.textContent = file.name;
    }
    setUploadBusy(true);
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
    setStatus("processing");
    persistStatus("processing", false, data.id);
    setBadge("processing");
    setUploadBusy(false);
    startPolling(data.id);
  } catch (error) {
    console.error("errors", error);
    const message = friendlyError(error.message);
    setStatus(message, true);
    persistStatus(message, false);
    setBadge("idle");
    setUploadBusy(false);
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "RECORDING_STATUS") {
    setStatus(message.status, Boolean(message.error));
    if (message.status === "recording" && !recordingStartedAt) {
      startElapsedTimer(message.startedAt ? new Date(message.startedAt).getTime() : Date.now());
    }
    setBadge(message.status === "recording" ? "recording" : message.status === "processing" ? "processing" : "idle");
    persistStatus(
      message.status,
      message.status === "recording",
      undefined,
      message.status === "recording" && recordingStartedAt ? new Date(recordingStartedAt).toISOString() : undefined
    );
  }
});

chrome.storage.local.get(["lastStatus", "isRecording", "lastMeetingId", "recordingStartedAt"], ({ lastStatus, isRecording, lastMeetingId, recordingStartedAt: storedStartedAt }) => {
  setStatus(lastStatus || "idle");
  const canCancel = lastStatus === "starting" || lastStatus === "stopping";
  setRecordingControls(Boolean(isRecording) && lastStatus === "recording", canCancel);

  if (lastStatus === "recording" && isRecording && storedStartedAt) {
    startElapsedTimer(new Date(storedStartedAt).getTime());
    setStatus("recording");
    setBadge("recording");
  }

  if (lastStatus === "processing" && lastMeetingId) {
    setBadge("processing");
    startPolling(lastMeetingId);
  }

  syncOffscreenState();
});

startButton.addEventListener("click", startRecording);
stopButton.addEventListener("click", stopRecording);
recordingsButton.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("recordings.html") });
});
mediaFileInput.addEventListener("change", () => {
  if (importStatus) {
    importStatus.textContent = mediaFileInput.files?.[0]?.name || "";
  }
  syncImportControls();
});
importButton.addEventListener("click", uploadMediaFile);

ensureLocalService().catch((error) => {
  console.warn("local service autostart failed", error);
  setServiceStatus("Offline", true);
});
