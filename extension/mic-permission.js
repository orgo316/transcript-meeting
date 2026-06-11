const grantButton = document.getElementById("grantButton");
const statusLine = document.getElementById("status");

function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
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

function getPendingRecording() {
  return chrome.storage.local.get("pendingRecording").then(({ pendingRecording }) => pendingRecording);
}

function setRecordingBadge() {
  if (!chrome.action) {
    return;
  }
  chrome.action.setBadgeText({ text: "REC" });
  chrome.action.setBadgeBackgroundColor({ color: "#d92d20" });
  chrome.action.setTitle({ title: "Meeting Recorder: recording" });
}

function persistRecordingStarted(startedAt) {
  chrome.storage.local.set({
    lastStatus: "recording",
    isRecording: true,
    recordingStartedAt: startedAt || new Date().toISOString()
  });
}

function setStatus(message, isError = false) {
  statusLine.textContent = message;
  statusLine.classList.toggle("error", isError);
}

function describeError(error) {
  const details = {
    name: error?.name,
    message: error?.message,
    constraint: error?.constraint
  };
  console.error(`microphone permission page error ${JSON.stringify(details)}`);

  if (error?.name === "NotFoundError" || error?.name === "DevicesNotFoundError") {
    return "Microphone not found. Connect or enable a microphone in system settings.";
  }
  if (error?.name === "NotReadableError" || error?.name === "TrackStartError") {
    return "Microphone is busy or blocked by the operating system.";
  }
  if (error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError") {
    return "Microphone permission denied. Enable Chrome in macOS Microphone settings and allow this page when prompted.";
  }
  return error?.message || "Microphone permission denied.";
}

async function startPendingRecording() {
  const pending = await getPendingRecording();
  if (!pending?.metadata?.tabId) {
    setStatus("Microphone access granted. Return to the meeting tab and click Start again.");
    return;
  }

  setStatus("Microphone access granted. Starting recording for the meeting tab...");
  await ensureOffscreenDocument();
  await sendMessage({ target: "offscreen", type: "RESET_RECORDING" }).catch(() => {});

  const streamId = await chrome.tabCapture.getMediaStreamId({
    targetTabId: pending.metadata.tabId
  });

  const response = await sendMessage({
    target: "offscreen",
    type: "START_RECORDING",
    language: pending.language || "auto",
    streamId,
    metadata: pending.metadata
  });

  if (!response?.ok) {
    throw new Error(response?.error || "Could not start recording");
  }

  persistRecordingStarted(response.startedAt);
  setRecordingBadge();
  chrome.storage.local.remove("pendingRecording");
  setStatus("Recording started. You can return to the meeting tab and stop recording from the extension popup.");

  try {
    await chrome.tabs.update(pending.metadata.tabId, { active: true });
  } catch (_error) {
    // Returning to the tab is convenient, but recording has already started.
  }
}

async function requestPermission() {
  grantButton.disabled = true;
  setStatus("Requesting microphone access...");

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
    await startPendingRecording();
  } catch (error) {
    setStatus(describeError(error), true);
  } finally {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
    }
    grantButton.disabled = false;
  }
}

grantButton.addEventListener("click", requestPermission);
