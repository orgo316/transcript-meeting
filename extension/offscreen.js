const LOCAL_SERVICE_URL = "http://localhost:8765";
const PREFERRED_MIME_TYPES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=opus",
  "video/webm"
];
const RECORDER_TIMESLICE_MS = 1000;

let recorder = null;
let chunks = [];
let tabStream = null;
let micStream = null;
let mixedStream = null;
let audioContext = null;
let audioNodes = [];
let startedAt = null;
let activeLanguage = "auto";
let activeMetadata = {};
let isStopping = false;
let activeMimeType = "video/webm";
let pendingUpload = null;

function updateStatus(status, error = false) {
  chrome.runtime.sendMessage({ type: "RECORDING_STATUS", status, error, startedAt }).catch(() => {});
}

function getRecordingState() {
  return {
    ok: true,
    isRecording: recorder?.state === "recording",
    recorderState: recorder?.state || "inactive",
    startedAt,
    chunksCount: chunks.length,
    hasPendingUpload: Boolean(pendingUpload)
  };
}

function normalizeError(error, fallback) {
  if (!error) {
    return fallback;
  }
  console.error("microphone permission error", {
    name: error.name,
    message: error.message,
    constraint: error.constraint
  });
  if (error.name === "NotFoundError" || error.name === "DevicesNotFoundError") {
    return "microphone not found. Connect or enable a microphone in system settings";
  }
  if (error.name === "NotReadableError" || error.name === "TrackStartError") {
    return "microphone is busy or blocked by the operating system";
  }
  if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") {
    return "microphone permission denied. Enable Chrome in macOS Microphone settings and allow this extension in Chrome site settings";
  }
  return error.message || fallback;
}

function getRecorderOptions() {
  const mimeType = PREFERRED_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type)) || "";
  activeMimeType = mimeType || "video/webm";

  return {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: 2500000,
    audioBitsPerSecond: 128000
  };
}

function tabCaptureConstraints(streamId, includeAudio = true) {
  const source = {
    mandatory: {
      chromeMediaSource: "tab",
      chromeMediaSourceId: streamId
    }
  };

  return {
    audio: includeAudio ? source : false,
    video: source
  };
}

async function captureTabStream(streamId) {
  try {
    return await navigator.mediaDevices.getUserMedia(tabCaptureConstraints(streamId, true));
  } catch (error) {
    console.warn("tab audio+video capture failed, retrying video-only", error);
    try {
      return await navigator.mediaDevices.getUserMedia(tabCaptureConstraints(streamId, false));
    } catch {
      throw error;
    }
  }
}

async function createAudioMixer() {
  audioContext = new AudioContext();
  if (audioContext.state === "suspended") {
    await audioContext.resume().catch(() => {});
  }
  return audioContext.createMediaStreamDestination();
}

function connectAudioTrack(stream, destination, monitor = false) {
  const tracks = stream?.getAudioTracks() || [];
  if (tracks.length === 0) {
    return false;
  }

  const source = audioContext.createMediaStreamSource(new MediaStream(tracks));
  source.connect(destination);
  if (monitor) {
    source.connect(audioContext.destination);
  }
  audioNodes.push(source);
  return true;
}

async function startRecording(language, metadata, streamId) {
  if (recorder?.state === "recording") {
    return { ok: false, error: "Recording is already running" };
  }

  try {
    console.log("start recording");
    chunks = [];
    isStopping = false;
    activeLanguage = language || "auto";
    activeMetadata = metadata || {};
    startedAt = new Date().toISOString();

    if (!streamId) {
      throw new Error("tab capture failed");
    }

    tabStream = await captureTabStream(streamId);

    if (!tabStream) {
      throw new Error("tab capture failed");
    }
    console.log("tab stream captured");

    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      micStream = null;
      console.warn(normalizeError(error, "microphone permission denied"));
    }
    console.log(micStream ? "mic stream captured" : "mic stream unavailable, continuing without microphone");

    const destination = await createAudioMixer();
    const hasTabAudio = connectAudioTrack(tabStream, destination, true);
    const hasMicAudio = connectAudioTrack(micStream, destination, false);

    const videoTrack = tabStream.getVideoTracks()[0];
    const mixedAudioTrack = destination.stream.getAudioTracks()[0];

    if (!videoTrack) {
      throw new Error("tab capture failed");
    }

    for (const track of [videoTrack, ...tabStream.getAudioTracks(), ...(micStream?.getAudioTracks() || [])]) {
      track.addEventListener("ended", () => {
        if (recorder?.state === "recording" && !isStopping) {
          stopRecording().catch((error) => console.error("errors", error));
        }
      });
    }

    mixedStream = new MediaStream(mixedAudioTrack ? [videoTrack, mixedAudioTrack] : [videoTrack]);
    recorder = new MediaRecorder(mixedStream, getRecorderOptions());

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    recorder.start(RECORDER_TIMESLICE_MS);
    console.log("recorder started", {
      mimeType: recorder.mimeType,
      hasTabAudio,
      hasMicAudio,
      hasMixedAudio: Boolean(mixedAudioTrack)
    });
    updateStatus("recording");

    return { ok: true, startedAt };
  } catch (error) {
    console.error("errors", error);
    await cleanupStreams();
    updateStatus(error.message, true);
    return { ok: false, error: error.message };
  }
}

function stopRecorder() {
  return new Promise((resolve, reject) => {
    const activeRecorder = recorder;
    if (!activeRecorder || activeRecorder.state !== "recording") {
      reject(new Error("No active recording"));
      return;
    }

    let settled = false;
    const finish = (callback, value) => {
      if (settled) {
        return;
      }
      settled = true;
      callback(value);
    };

    activeRecorder.onerror = () => finish(reject, new Error("MediaRecorder failed"));
    activeRecorder.onstop = () => finish(resolve);

    try {
      activeRecorder.requestData();
    } catch (error) {
      console.warn("requestData failed before stop", error);
    }
    activeRecorder.stop();
  });
}

async function stopRecording() {
  try {
    isStopping = true;
    await stopRecorder();
    console.log("recorder stopped");
    updateStatus("processing");

    const endedAt = new Date().toISOString();
    const blob = new Blob(chunks, { type: activeMimeType });
    if (blob.size === 0) {
      throw new Error("recording produced no media data");
    }

    pendingUpload = { blob, endedAt };
    await cleanupStreams();

    const result = await uploadRecording(blob, endedAt);
    pendingUpload = null;
    return { ok: true, id: result.id, status: result.status };
  } catch (error) {
    console.error("errors", error);
    await cleanupStreams();
    updateStatus(error.message, true);
    return { ok: false, error: error.message };
  }
}

async function uploadRecording(blob, endedAt) {
  console.log("upload started");
  const form = new FormData();
  form.append("file", blob, "meeting.webm");
  form.append("language", activeLanguage);
  form.append("pageTitle", activeMetadata.pageTitle || "");
  form.append("pageUrl", activeMetadata.pageUrl || "");
  form.append("startedAt", startedAt || "");
  form.append("endedAt", endedAt || "");

  let response;
  try {
    response = await fetch(`${LOCAL_SERVICE_URL}/meetings`, {
      method: "POST",
      body: form
    });
  } catch (error) {
    throw new Error("Local service is not running. Start the local Python service on http://localhost:8765");
  }

  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || "Upload failed");
  }

  const data = await response.json();
  console.log("upload completed");
  updateStatus("processing");
  return data;
}

async function retryPendingUpload() {
  if (!pendingUpload) {
    return { ok: false, error: "No pending upload" };
  }

  try {
    updateStatus("processing");
    const result = await uploadRecording(pendingUpload.blob, pendingUpload.endedAt);
    pendingUpload = null;
    return { ok: true, id: result.id, status: result.status };
  } catch (error) {
    console.error("errors", error);
    updateStatus(error.message, true);
    return { ok: false, error: error.message };
  }
}

async function cleanupStreams() {
  for (const stream of [tabStream, micStream, mixedStream]) {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
    }
  }

  if (audioContext) {
    await audioContext.close().catch(() => {});
  }

  audioNodes = [];
  tabStream = null;
  micStream = null;
  mixedStream = null;
  audioContext = null;
  recorder = null;
  isStopping = false;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "offscreen") {
    return false;
  }

  if (message.type === "START_RECORDING") {
    startRecording(message.language, message.metadata, message.streamId).then(sendResponse);
    return true;
  }

  if (message.type === "STOP_RECORDING") {
    stopRecording().then(sendResponse);
    return true;
  }

  if (message.type === "RESET_RECORDING") {
    cleanupStreams()
      .then(() => {
        chunks = [];
        pendingUpload = null;
        sendResponse({ ok: true });
      })
      .catch((error) => {
        console.error("errors", error);
        sendResponse({ ok: false, error: error.message });
      });
    return true;
  }

  if (message.type === "GET_RECORDING_STATE") {
    sendResponse(getRecordingState());
    return false;
  }

  if (message.type === "RETRY_PENDING_UPLOAD") {
    retryPendingUpload().then(sendResponse);
    return true;
  }

  return false;
});
