// Canvas-based animation with recording support
const $ = (s)=>document.querySelector(s);
const canvas = $("#stage");
const ctx = canvas.getContext("2d");
const W = canvas.width, H = canvas.height;

const form = $("#controlsForm");
const btnStop = $("#btnStop");
const aDownload = $("#downloadLink");

const inputCity = $("#cityInput");
const inputSpeed = $("#speedInput");
const inputLift = $("#liftSec");
const inputHoldWhite = $("#holdWhite");
const inputMaskSlide = $("#maskSlide");
const inputTrans = $("#transitionSec");
const inputTotal = $("#totalSec");
const inputFinalFade = $("#finalFade");
const inputFiles = $("#fileInput");
const recordToggle = $("#recordToggle");

let imgs = [];
let imgIdx = 0;
let startTime = 0;
let rafId = null;
let swappingTimer = null;
let recording = null;
let recorder = null;
let recordedChunks = [];

function reset() {
  cancelAnimationFrame(rafId);
  if (swappingTimer) clearInterval(swappingTimer);
  if (recorder && recorder.state !== "inactive") recorder.stop();
  recordedChunks = [];
  aDownload.classList.add("hidden");
  ctx.fillStyle = "#000"; ctx.fillRect(0,0,W,H);
}

function filesToBitmaps(files) {
  const arr = Array.from(files || []);
  return Promise.all(arr.map(async f => {
    const url = URL.createObjectURL(f);
    const img = await createImageBitmap(await (await fetch(url)).blob());
    return img;
  }));
}

// Easing for lift (smooth-out)
const easeOutCubic = (t)=> 1 - Math.pow(1 - t, 3);

function drawText(text, y, color="#fff", alpha=1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  const maxWidth = W * 0.9;
  let fontSize = 180; // base
  ctx.font = `900 ${fontSize}px system-ui, Arial`;
  // shrink to fit if needed
  while (ctx.measureText(text).width > maxWidth && fontSize > 40) {
    fontSize -= 4;
    ctx.font = `900 ${fontSize}px system-ui, Arial`;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, W/2, y);
  ctx.restore();
  return fontSize;
}

function clipText(text, y) {
  ctx.save();
  const maxWidth = W * 0.9;
  let fontSize = 180;
  ctx.font = `900 ${fontSize}px system-ui, Arial`;
  while (ctx.measureText(text).width > maxWidth && fontSize > 40) {
    fontSize -= 4;
    ctx.font = `900 ${fontSize}px system-ui, Arial`;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.beginPath();
  const metrics = ctx.measureText(text);
  // approximate text path by drawing the text to offscreen and using globalCompositeOperation later instead of actual path
  // We'll use clip with fillText via canvas text path
  // Use the canvas text as clipping region:
  // Create a path from text
  // Not all browsers support ctx.clip with text directly, so we use fill then clip with destination-in later.
  // Workaround: We'll draw slideshow first, then draw a mask by compositing.
  ctx.restore();
}

function drawImageCover(img, alpha=1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const iw = img.width, ih = img.height;
  const scale = Math.max(W/iw, H/ih);
  const dw = iw*scale, dh = ih*scale;
  const dx = (W - dw)/2, dy = (H - dh)/2;
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

function renderFrame(params, now) {
  const {
    text, speedMs, liftSec, holdWhite, maskSlide, transitionSec, totalSec, finalFade
  } = params;
  const t = (now - startTime) / 1000; // seconds

  // Timings
  const tLiftEnd = liftSec;
  const tWhiteEnd = tLiftEnd + holdWhite;
  const tMaskEnd = tWhiteEnd + maskSlide;
  const tTransEnd = tMaskEnd + transitionSec;
  const tFadeStart = Math.max(totalSec - finalFade, tTransEnd);
  const tEnd = totalSec;

  // background always black initially
  ctx.fillStyle = "#000";
  ctx.fillRect(0,0,W,H);

  // Which image index for slideshow
  const elapsedMs = (now - startTime);
  const frameIdx = Math.floor(elapsedMs / speedMs) % Math.max(imgs.length,1);
  const curr = imgs[frameIdx] || null;

  // 1) Lift in (white text)
  if (t <= tLiftEnd) {
    // y from below to center
    const p = easeOutCubic(Math.min(1, t / liftSec));
    const y = H * (1 - 0.5 * p); // starts near bottom, ends at center (H*0.5)
    drawText(text, y, "#fff", 1);
  }
  // 2) Hold white
  else if (t <= tWhiteEnd) {
    drawText(text, H/2, "#fff", 1);
  }
  // 3) Masked slideshow inside text, word stays centered
  else if (t <= tMaskEnd) {
    if (curr) {
      // Draw slideshow into an offscreen, then composite into text
      // Approach: draw image, then composite text mask
      // Step A: draw image
      drawImageCover(curr, 1);
      // Step B: keep only where text is
      ctx.globalCompositeOperation = "destination-in";
      drawText(text, H/2, "#fff", 1);
      ctx.globalCompositeOperation = "source-over";
    }
  }
  // 4) Transition to fullscreen: fade text out while revealing fullscreen image
  else if (t <= tTransEnd) {
    const tp = (t - tMaskEnd) / transitionSec; // 0..1
    if (curr) {
      // background image fade in
      drawImageCover(curr, tp);
    }
    // text masked slideshow still present but fading out
    if (curr) {
      drawImageCover(curr, 1);
      ctx.globalCompositeOperation = "destination-in";
      drawText(text, H/2, "#fff", 1 - tp); // fade out mask
      ctx.globalCompositeOperation = "source-over";
    }
  }
  // 5) Fullscreen slideshow
  else if (t < tFadeStart) {
    if (curr) drawImageCover(curr, 1);
  }
  // 6) Fade to black
  else if (t <= tEnd) {
    if (curr) drawImageCover(curr, 1);
    const fp = (t - tFadeStart) / Math.max(0.001, (tEnd - tFadeStart));
    ctx.fillStyle = `rgba(0,0,0,${Math.min(1, fp)})`;
    ctx.fillRect(0,0,W,H);
  }

  if (t < tEnd) {
    rafId = requestAnimationFrame(ts => renderFrame(params, ts));
  } else {
    finishRecording();
  }
}

function startRecording(totalSec, fps=30) {
  if (!recordToggle.checked) return;
  const stream = canvas.captureStream(fps);
  const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9") ? "video/webm;codecs=vp9" :
               (MediaRecorder.isTypeSupported("video/webm;codecs=vp8") ? "video/webm;codecs=vp8" : "video/webm");
  recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
  recorder.ondataavailable = (e)=>{ if (e.data && e.data.size) recordedChunks.push(e.data); };
  recorder.onstop = ()=>{
    const blob = new Blob(recordedChunks, { type: recorder.mimeType || "video/webm" });
    const url = URL.createObjectURL(blob);
    aDownload.href = url;
    aDownload.classList.remove("hidden");
  };
  recorder.start();
  recording = true;
  // Ensure stop at end as fallback
  setTimeout(()=>{ if (recorder && recorder.state !== "inactive") recorder.stop(); }, totalSec*1000 + 500);
}

function finishRecording() {
  if (recordToggle.checked && recorder && recorder.state !== "inactive") {
    recorder.stop();
  }
}

form.addEventListener("submit", async (e)=>{
  e.preventDefault();
  reset();

  const files = inputFiles.files;
  if (!files.length) { alert("Seleciona algumas fotos primeiro."); return; }

  imgs = await filesToBitmaps(files);
  if (!imgs.length) { alert("Não foi possível ler as imagens."); return; }

  const params = {
    text: inputCity.value.trim() || "Cidade",
    speedMs: Math.max(10, parseInt(inputSpeed.value,10) || 100),
    liftSec: Math.max(0.2, parseFloat(inputLift.value) || 1.0),
    holdWhite: Math.max(0.1, parseFloat(inputHoldWhite.value) || 0.5),
    maskSlide: Math.max(0.5, parseFloat(inputMaskSlide.value) || 1.0),
    transitionSec: Math.max(0.3, parseFloat(inputTrans.value) || 0.6),
    totalSec: Math.max(5, parseFloat(inputTotal.value) || 10),
    finalFade: Math.max(0.3, parseFloat(inputFinalFade.value) || 1.2),
  };

  // Prepare slideshow swapper
  imgIdx = 0;
  if (swappingTimer) clearInterval(swappingTimer);
  swappingTimer = setInterval(()=>{ imgIdx = (imgIdx+1) % imgs.length; }, params.speedMs);

  // Animation start
  startTime = performance.now();
  startRecording(params.totalSec, 30);
  rafId = requestAnimationFrame(ts => renderFrame(params, ts));
});

btnStop.addEventListener("click", ()=>{
  if (recorder && recorder.state !== "inactive") recorder.stop();
  cancelAnimationFrame(rafId);
});

// Initial black frame
ctx.fillStyle = "#000"; ctx.fillRect(0,0,W,H);
