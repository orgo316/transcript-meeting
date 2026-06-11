const LOCAL_SERVICE_URL = "http://localhost:8765";
const NATIVE_HOST_NAME = "com.local_meeting_recorder.launcher";
const SERVICE_CHECK_TIMEOUT_MS = 900;

const params = new URLSearchParams(window.location.search);
const meetingId = params.get("id");

const title = document.getElementById("title");
const statusLine = document.getElementById("status");
const serviceStatus = document.getElementById("serviceStatus");
const meetingMeta = document.getElementById("meetingMeta");
const videoPlayer = document.getElementById("videoPlayer");
const audioPlayer = document.getElementById("audioPlayer");
const sourceLink = document.getElementById("sourceLink");
const txtLink = document.getElementById("txtLink");
const jsonLink = document.getElementById("jsonLink");
const openFolderButton = document.getElementById("openFolderButton");
const revealSourceButton = document.getElementById("revealSourceButton");
const revealTxtButton = document.getElementById("revealTxtButton");
const reprocessButton = document.getElementById("reprocessButton");
const deleteButton = document.getElementById("deleteButton");
const transcriptText = document.getElementById("transcriptText");
const transcriptJson = document.getElementById("transcriptJson");
const progressWrap = document.getElementById("progressWrap");
const progressFill = document.getElementById("progressFill");
const progressText = document.getElementById("progressText");
const AUDIO_EXTENSIONS = new Set(["aac", "aiff", "alac", "flac", "m4a", "mp3", "ogg", "opus", "wav", "wma"]);
let transcriptPollTimer = null;

function setStatus(status, isError = false) {
  statusLine.textContent = `Status: ${status}`;
  statusLine.classList.toggle("error", isError);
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

function setProgress(progress, status = "") {
  if (!progressWrap || !progressFill || !progressText) {
    return;
  }

  if (!progress || !["queued", "processing"].includes(status)) {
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
    setServiceStatus(response.ok ? "Ready" : "Offline", !response.ok);
    return response.ok;
  } catch {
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

function fileUrl(filename) {
  return `${LOCAL_SERVICE_URL}/meetings/${encodeURIComponent(meetingId)}/file/${encodeURIComponent(filename)}`;
}

function formatDate(value) {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function extensionFor(filename) {
  const parts = String(filename || "").split(".");
  return parts.length > 1 ? parts.pop().toLowerCase() : "";
}

function isAudioSource(metadata, sourceFilename) {
  const contentType = String(metadata?.content_type || "");
  return contentType.startsWith("audio/") || AUDIO_EXTENSIONS.has(extensionFor(sourceFilename));
}

async function postLocalAction(path) {
  await ensureLocalService();
  const response = await fetch(`${LOCAL_SERVICE_URL}${path}`, { method: "POST" });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || "Local file action failed");
  }
}

async function openFolder() {
  try {
    await postLocalAction(`/meetings/${encodeURIComponent(meetingId)}/open-folder`);
  } catch (error) {
    console.error("errors", error);
    setStatus(error.message, true);
  }
}

async function revealFile(filename) {
  try {
    await postLocalAction(`/meetings/${encodeURIComponent(meetingId)}/file/${encodeURIComponent(filename)}/reveal`);
  } catch (error) {
    console.error("errors", error);
    setStatus(error.message, true);
  }
}

async function reprocessMeeting() {
  try {
    setStatus("queued");
    await postLocalAction(`/meetings/${encodeURIComponent(meetingId)}/reprocess`);
    transcriptText.textContent = "Re-transcription started. Refresh this page in a bit.";
    transcriptJson.textContent = "{}";
    startTranscriptPolling();
  } catch (error) {
    console.error("errors", error);
    setStatus(error.message, true);
  }
}

async function deleteMeeting() {
  if (!meetingId || !window.confirm("Delete this recording and all local files?")) {
    return;
  }

  try {
    await ensureLocalService();
    const response = await fetch(`${LOCAL_SERVICE_URL}/meetings/${encodeURIComponent(meetingId)}`, {
      method: "DELETE"
    });
    if (!response.ok) {
      const message = await response.text();
      throw new Error(message || "Could not delete recording");
    }
    window.location.href = chrome.runtime.getURL("recordings.html");
  } catch (error) {
    console.error("errors", error);
    setStatus(error.message, true);
  }
}

function startTranscriptPolling() {
  if (transcriptPollTimer) {
    clearInterval(transcriptPollTimer);
  }

  const poll = async () => {
    try {
      await ensureLocalService();
      const response = await fetch(`${LOCAL_SERVICE_URL}/meetings/${encodeURIComponent(meetingId)}/status`);
      if (!response.ok) {
        throw new Error("Could not load transcription status");
      }
      const data = await response.json();
      setStatus(data.status === "failed" ? friendlyError(data.error) : data.status, data.status === "failed");
      setProgress(data, data.status);

      if (data.status === "completed" || data.status === "failed") {
        clearInterval(transcriptPollTimer);
        transcriptPollTimer = null;
        loadTranscript();
      }
    } catch (error) {
      console.error("errors", error);
      clearInterval(transcriptPollTimer);
      transcriptPollTimer = null;
      setStatus(friendlyError(error.message), true);
      setProgress(null);
    }
  };

  poll();
  transcriptPollTimer = setInterval(poll, 3000);
}

async function loadTranscript() {
  if (!meetingId) {
    setStatus("missing meeting id", true);
    return;
  }

  try {
    await ensureLocalService();
    const response = await fetch(`${LOCAL_SERVICE_URL}/meetings/${encodeURIComponent(meetingId)}`);
    if (!response.ok) {
      throw new Error("Local service is not running. Start the local Python service on http://localhost:8765");
    }

    const data = await response.json();
    const meetingTitle = data.metadata?.title || "Meeting Transcript";
    const startedAt = formatDate(data.metadata?.started_at);
    const sourceUrl = data.metadata?.source_url || "";
    const sourceFilename = data.metadata?.files?.source || data.metadata?.files?.video || "meeting.webm";
    const sourceHref = fileUrl(sourceFilename);
    const audioOnly = isAudioSource(data.metadata, sourceFilename);

    title.textContent = meetingTitle;
    setStatus(data.status === "failed" ? friendlyError(data.metadata?.error) : data.status, data.status === "failed");
    setProgress(data.metadata?.progress, data.status);
    meetingMeta.textContent = [startedAt, sourceUrl].filter(Boolean).join(" | ");
    transcriptText.textContent = data.transcriptText || "";
    transcriptJson.textContent = JSON.stringify(data.transcriptJson || {}, null, 2);

    videoPlayer.hidden = audioOnly;
    audioPlayer.hidden = !audioOnly;
    if (audioOnly) {
      audioPlayer.src = sourceHref;
      videoPlayer.removeAttribute("src");
    } else {
      videoPlayer.src = sourceHref;
      audioPlayer.removeAttribute("src");
    }

    sourceLink.href = sourceHref;
    txtLink.href = fileUrl("transcript.txt");
    jsonLink.href = fileUrl("transcript.json");

    if (["queued", "processing"].includes(data.status)) {
      startTranscriptPolling();
    } else if (transcriptPollTimer) {
      clearInterval(transcriptPollTimer);
      transcriptPollTimer = null;
    }
  } catch (error) {
    console.error("errors", error);
    setStatus(friendlyError(error.message), true);
    setProgress(null);
    transcriptText.textContent = "";
    transcriptJson.textContent = "";
  }
}

openFolderButton.addEventListener("click", openFolder);
revealSourceButton.addEventListener("click", async () => {
  try {
    await ensureLocalService();
    const response = await fetch(`${LOCAL_SERVICE_URL}/meetings/${encodeURIComponent(meetingId)}`);
    if (!response.ok) {
      throw new Error("Local service is not running. Start the local Python service on http://localhost:8765");
    }
    const data = await response.json();
    const sourceFilename = data.metadata?.files?.source || data.metadata?.files?.video || "meeting.webm";
    await revealFile(sourceFilename);
  } catch (error) {
    console.error("errors", error);
    setStatus(error.message, true);
  }
});
revealTxtButton.addEventListener("click", () => revealFile("transcript.txt"));
reprocessButton.addEventListener("click", reprocessMeeting);
deleteButton.addEventListener("click", deleteMeeting);

loadTranscript();
