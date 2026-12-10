// VERSION 1.5: Universal D-pad stop/settings.
// WURD Knife Practice DMZ v1.4 (2026-10-20) — faster moving targets and real in-flight lead-throw hit checks.
// WURD Knife Practice DMZ perspective trainer v20261018-1.0
// Starting approximations; actual DMZ rates require in-game measurements.
"use strict";

const modeSelect = document.getElementById("modeSelect");
const drillTypeSelect = document.getElementById("drillTypeSelect");
const targetSpeedSelect = document.getElementById("targetSpeedSelect");
const targetSizeSelect = document.getElementById("targetSizeSelect");
const sensitivitySelect = document.getElementById("sensitivitySelect");
const drillLengthSelect = document.getElementById("drillLengthSelect");
const startBtn = document.getElementById("startBtn");
const fullscreenBtn = document.getElementById("fullscreenBtn");
const gameArea = document.getElementById("gameArea");
const arena = document.getElementById("arena");
const targetLayer = document.getElementById("targetLayer");
const knifeLayer = document.getElementById("knifeLayer");
const crosshair = document.getElementById("crosshair");
const countdown = document.getElementById("countdown");
const hitMarker = document.getElementById("hitMarker");
const controllerStatus = document.getElementById("controllerStatus");
const aimStatus = document.getElementById("aimStatus");
const r1Status = document.getElementById("r1Status");
const keyboardHelp = document.getElementById("keyboardHelp");
const knifeReady = document.getElementById("knifeReady");
const knifeReadyText = document.getElementById("knifeReadyText");
const feedback = document.getElementById("feedback");

const hitsEl = document.getElementById("hits");
const throwsEl = document.getElementById("throws");
const accuracyEl = document.getElementById("accuracy");
const escapedEl = document.getElementById("escaped");
const averageReactionEl = document.getElementById("averageReaction");
const centerHitsEl = document.getElementById("centerHits");
const streakEl = document.getElementById("streak");
const bestStreakEl = document.getElementById("bestStreak");
const roundsCompletedEl = document.getElementById("roundsCompleted");
const roundGoalEl = document.getElementById("roundGoal");

const perfectSound = new Audio("/static/sounds/perfect.mp3");
perfectSound.volume = 0.55;

const wrongSound = new Audio("/static/sounds/wrong.mp3");
wrongSound.volume = 0.16;
const AUDIO_VOLUME_KEY = "wurdKnifePracticeVolumePercent";
let volumePercent = 100;
try {
    const savedVolume = localStorage.getItem(AUDIO_VOLUME_KEY);
    if (savedVolume !== null && Number.isFinite(Number(savedVolume))) {
        volumePercent = Math.round(Math.max(0, Math.min(100, Number(savedVolume))));
    }
} catch { /* Browser storage may be unavailable. */ }
function updateKnifeAudioVolume() {
    perfectSound.volume = 0.55 * volumePercent / 100;
    wrongSound.volume = 0.16 * volumePercent / 100;
    perfectSound.muted = wrongSound.muted = volumePercent === 0;
}
function setupKnifeAudioUI() {
    const wrap = document.createElement("div");
    wrap.style.cssText = "margin:8px 0;display:flex;align-items:center;gap:10px;flex-wrap:wrap";
    const name = document.createElement("label");
    name.textContent = "Practice sound: ";
    const slider = document.createElement("input");
    slider.type = "range"; slider.min = "0"; slider.max = "100"; slider.step = "5";
    slider.value = String(volumePercent);
    slider.setAttribute("aria-label", "Practice volume");
    const value = document.createElement("span");
    const muteLabel = document.createElement("label");
    const mute = document.createElement("input");
    mute.type = "checkbox";
    let previousAudible = volumePercent || 100;
    const refresh = () => {
        value.textContent = volumePercent === 0 ? "Muted" : `${volumePercent}%`;
        slider.value = String(volumePercent);
        mute.checked = volumePercent === 0;
        updateKnifeAudioVolume();
        try { localStorage.setItem(AUDIO_VOLUME_KEY, String(volumePercent)); } catch {}
    };
    slider.addEventListener("input", () => {
        volumePercent = Number(slider.value);
        if (volumePercent > 0) previousAudible = volumePercent;
        refresh();
    });
    mute.addEventListener("change", () => {
        if (mute.checked) { if (volumePercent > 0) previousAudible = volumePercent; volumePercent = 0; }
        else volumePercent = previousAudible;
        refresh();
    });
    name.appendChild(slider);
    muteLabel.append(mute, document.createTextNode(" Mute"));
    wrap.append(name, value, muteLabel);
    gameArea.parentElement.insertBefore(wrap, gameArea);
    refresh();
}


// Standard browser Gamepad mapping for a DualSense controller.
const LEFT_STICK_X_AXIS = 0;
const LEFT_STICK_Y_AXIS = 1;
const RIGHT_STICK_X_AXIS = 2;
const RIGHT_STICK_Y_AXIS = 3;
const R1_BUTTON_INDEX = 5;
const PS_HOME_BUTTON_INDEX = 16;
const WURD_HOME_URL = "/";
const LEFT_STICK_MIN = 0.10;
const RIGHT_STICK_MIN = 0.10;
const LEFT_STICK_MAX = 0.99;
const RIGHT_STICK_MAX = 0.99;
// An adjustable approximation of the DMZ "Standard" response curve.
// This is NOT a reverse-engineered Call of Duty response function.
const STANDARD_AIM_CURVE_EXPONENT = 1.5;
const DMZ_HORIZONTAL_SENSITIVITY = 9;
const DMZ_VERTICAL_SENSITIVITY = 7;
const DMZ_ADS_MULTIPLIER = 0.85; // Reference only: hip-fire knife drills do not ADS.
const MOVE_SPEED_STORAGE_KEY = "wurdKnifePracticeMoveSpeed";
const DEFAULT_MOVE_SPEED = 90;
const MIN_MOVE_SPEED = 10;
const MAX_MOVE_SPEED = 300;
let moveSpeedInput = null;
const KNIFE_RECOVERY_MS = 570;
const KNIFE_FLIGHT_SPEED_MPS = 85; // 3D: hit test occurs when the knife reaches the enemy.
let pendingKnifeFlight = null;
const NEXT_TARGET_DELAY_MS = 560;
const AIM_SPEED_STORAGE_KEY = "wurdKnifePracticeAimSpeed";
const DEFAULT_AIM_SPEED = 200;
const MIN_AIM_SPEED = 25;
const MAX_AIM_SPEED = 1000;
// Left-stick movement speed is independent of right-stick Aim Speed.

const SPEED_SETTINGS = {
    slow: { moving: 30, visible: 2600, peekHold: 1450 },
    normal: { moving: 45, visible: 2050, peekHold: 1100 },
    fast: { moving: 60, visible: 1550, peekHold: 820 },
    elite: { moving: 78, visible: 1150, peekHold: 590 },
};

// Version 0.2: projected 3D training space. Approximate, not DMZ game physics.
const PERSPECTIVE_FOV_DEG = 75;
const CAMERA_HEIGHT_M = 1.7;
const ENEMY_HEIGHT_M = 1.75;
const DISTANCES_M = [2, 3, 5, 8, 10, 20, 40];
// Give close targets faster real-world lateral motion, in addition to
// their naturally faster on-screen motion from perspective projection.
function distanceMovementMultiplier(distanceM) {
    if (distanceM <= 2) return 1.7;
    if (distanceM <= 3) return 1.55;
    if (distanceM <= 5) return 1.4;
    if (distanceM <= 8) return 1.25;
    if (distanceM <= 10) return 1.15;
    if (distanceM <= 20) return 1.05;
    return 1.0;
}
const WALK_METERS_PER_SECOND = 4.0;
const VIEW_TURN_DEG_PER_SECOND = 155; // adjustable through existing Aim Speed
const PERSPECTIVE_STORAGE_KEY = "wurdKnifePerspectiveEnabled";
let perspectiveEnabled = true;
let cameraX = 0, cameraZ = 0, cameraYaw = 0, cameraPitch = 0;
let perspectiveCanvas = null, perspectiveCtx = null, distanceDisplay = null;
let perspectiveToggle = null;
// v0.9: Fix left/right sound orientation for browser Web Audio coordinates.
// v0.8: optional 360-degree sound hunt. The player must turn to find the target.
const AUDIO_HUNT_KEY = "wurdKnifeAudioHuntEnabled";
let audioHuntEnabled = false;
let audioHuntToggle = null;
let footstepsContext = null;
let footstepNoiseBuffer = null;
let nextFootstepAt = 0;
let activeFootstepVoices = [];
try { audioHuntEnabled = localStorage.getItem(AUDIO_HUNT_KEY) === "true"; } catch {}
function isAudioHunt() { return perspectiveEnabled && audioHuntEnabled; }
function setupAudioHuntUI(wrap) {
    const label = document.createElement("label");
    audioHuntToggle = document.createElement("input");
    audioHuntToggle.type = "checkbox";
    audioHuntToggle.checked = audioHuntEnabled;
    label.append(audioHuntToggle, document.createTextNode(" 360° Sound Hunt (headphones)"));
    const note = document.createElement("small");
    note.textContent = "Locate enemies by footsteps, including behind you. No directional indicator.";
    audioHuntToggle.addEventListener("change", () => {
        audioHuntEnabled = audioHuntToggle.checked;
        try { localStorage.setItem(AUDIO_HUNT_KEY, String(audioHuntEnabled)); } catch {}
        if (audioHuntEnabled && !perspectiveEnabled) {
            perspectiveEnabled = true;
            perspectiveToggle.checked = true;
            try { localStorage.setItem(PERSPECTIVE_STORAGE_KEY, "true"); } catch {}
        }
        startPractice();
    });
    wrap.append(label, note);
}
function initializeFootstepAudio() {
    if (!isAudioHunt() || volumePercent === 0) return;
    try {
        if (!footstepsContext) {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextClass) return;
            footstepsContext = new AudioContextClass();
            const length = Math.max(1, Math.floor(footstepsContext.sampleRate * 0.085));
            footstepNoiseBuffer = footstepsContext.createBuffer(1, length, footstepsContext.sampleRate);
            const samples = footstepNoiseBuffer.getChannelData(0);
            for (let i = 0; i < length; i++) {
                const envelope = Math.pow(1 - i / length, 2);
                samples[i] = (Math.random() * 2 - 1) * envelope;
            }
        }
        if (footstepsContext.state === "suspended") footstepsContext.resume().catch(() => {});
    } catch (error) { console.warn("Footstep audio unavailable:", error); }
}
function setAudioParam(param, value) {
    if (param?.setValueAtTime && footstepsContext) param.setValueAtTime(value, footstepsContext.currentTime);
}
function updateAudioListener() {
    if (!footstepsContext || !isAudioHunt()) return;
    const listener = footstepsContext.listener;
    setAudioParam(listener.positionX, cameraX);
    setAudioParam(listener.positionY, CAMERA_HEIGHT_M);
    setAudioParam(listener.positionZ, cameraZ);
    setAudioParam(listener.forwardX, Math.sin(cameraYaw));
    setAudioParam(listener.forwardY, 0);
    setAudioParam(listener.forwardZ, Math.cos(cameraYaw));
    setAudioParam(listener.upX, 0);
    setAudioParam(listener.upY, 1);
    setAudioParam(listener.upZ, 0);
    // Older browser API support.
    if (!listener.positionX && listener.setPosition) listener.setPosition(cameraX, CAMERA_HEIGHT_M, cameraZ);
    if (!listener.forwardX && listener.setOrientation)
        listener.setOrientation(Math.sin(cameraYaw), 0, Math.cos(cameraYaw), 0, 1, 0);
}
function playPositionalFootstep() {
    if (!footstepsContext || footstepsContext.state !== "running" || !footstepNoiseBuffer ||
        !isAudioHunt() || volumePercent === 0 || !activeTarget || activeTarget.resolved || (roundLocked && !perspectiveEnabled) || practicePaused) return;
    try {
        const ctx = footstepsContext;
        const src = ctx.createBufferSource();
        src.buffer = footstepNoiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = 680 + Math.random() * 280;
        const gain = ctx.createGain();
        gain.gain.value = 0.65 * volumePercent / 100;
        const panner = ctx.createPanner();
        panner.panningModel = "HRTF";
        panner.distanceModel = "inverse";
        panner.refDistance = 2;
        panner.maxDistance = 55;
        panner.rolloffFactor = 0.85;
        panner.coneInnerAngle = 360;
        panner.coneOuterAngle = 360;
        // Our visual camera uses +X as screen-right when facing +Z.
        // Web Audio's listener (+Z forward, +Y up) considers -X its right.
        // Mirror the SOUND ONLY across the current facing axis so the
        // footsteps agree with the visible enemy. World/aim are unchanged.
        const dx = activeTarget.worldX - cameraX;
        const dz = activeTarget.worldZ - cameraZ;
        const sin = Math.sin(cameraYaw), cos = Math.cos(cameraYaw);
        const visualRight = dx * cos - dz * sin;
        const visualForward = dx * sin + dz * cos;
        const soundX = cameraX - visualRight * cos + visualForward * sin;
        const soundZ = cameraZ + visualRight * sin + visualForward * cos;
        if (panner.positionX) {
            setAudioParam(panner.positionX, soundX);
            setAudioParam(panner.positionY, 0);
            setAudioParam(panner.positionZ, soundZ);
        } else if (panner.setPosition) panner.setPosition(soundX, 0, soundZ);
        src.connect(filter); filter.connect(gain); gain.connect(panner); panner.connect(ctx.destination);
        src.onended = () => { try { src.disconnect(); filter.disconnect(); gain.disconnect(); panner.disconnect(); } catch {} };
        src.start();
    } catch (error) { console.warn("Footstep playback unavailable:", error); }
}
function tickFootsteps(timestamp) {
    if (!isAudioHunt() || !activeTarget || activeTarget.resolved || (roundLocked && !perspectiveEnabled) || practicePaused) return;
    if (timestamp >= nextFootstepAt) {
        playPositionalFootstep();
        nextFootstepAt = timestamp + randomBetween(330, 490);
    }
}


function setupPerspectiveUI() {
    const wrap = document.createElement("div");
    wrap.style.cssText = "margin:8px 0;display:flex;align-items:center;gap:12px;flex-wrap:wrap";
    const label = document.createElement("label");
    perspectiveToggle = document.createElement("input");
    perspectiveToggle.type = "checkbox";
    try { perspectiveEnabled = localStorage.getItem(PERSPECTIVE_STORAGE_KEY) !== "false"; } catch {}
    perspectiveToggle.checked = perspectiveEnabled;
    label.append(perspectiveToggle, document.createTextNode(" 3D Perspective (v1.0)"));
    perspectiveToggle.addEventListener("change", () => {
        perspectiveEnabled = perspectiveToggle.checked;
        try { localStorage.setItem(PERSPECTIVE_STORAGE_KEY, String(perspectiveEnabled)); } catch {}
        startPractice();
    });
    const note = document.createElement("small");
    note.textContent = "Distance, true-size targets, camera turn and strafing (experimental)";
    wrap.append(label, note);
    setupAudioHuntUI(wrap);
    gameArea.parentElement.insertBefore(wrap, gameArea);
    // Put canvas behind targets, without modifying the HTML file.
    if (getComputedStyle(arena).position === "static") arena.style.position = "relative";
    perspectiveCanvas = document.createElement("canvas");
    perspectiveCanvas.setAttribute("aria-hidden", "true");
    perspectiveCanvas.className = "knife-perspective-scene";
    perspectiveCanvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1000";
    arena.insertBefore(perspectiveCanvas, arena.firstChild);
    const style=document.createElement("style");
    // v0.5: Put the solid 3D scene above the old arena decorations, but
    // below the target, knife, and reticle. Do NOT hide unknown children:
    // v0.4 accidentally concealed the crosshair via a parent selector.
    style.textContent = `
      #arena.knife-perspective { background-image:none!important; isolation:isolate; }
      #arena.knife-perspective::before,
      #arena.knife-perspective::after { content:none!important;display:none!important; }
      #arena.knife-perspective > canvas.knife-perspective-scene {
        position:absolute!important; inset:0!important;
        z-index:1000!important; display:block!important;
      }
      #arena.knife-perspective #targetLayer { z-index:1010!important; }
      #arena.knife-perspective #knifeLayer { z-index:1020!important; }
      #arena.knife-perspective #crosshair {
        z-index:1050!important; display:block!important;
        visibility:visible!important; opacity:1!important;
      }
      #arena.knife-perspective #hitMarker { z-index:1051!important; }
      #arena.knife-perspective #countdown { z-index:1052!important; }
      #arena.knife-perspective .knife-distance-display { z-index:1053!important; }
      #arena.knife-perspective .target { transition:none!important; }
      /* 2D hit/miss animations can replace the 3D perspective scale,
         briefly making the enemy appear to jump toward the camera. */
      #arena.knife-perspective .target.hit,
      #arena.knife-perspective .target.missed,
      #arena.knife-perspective .target.escaped {
        animation:none!important;
        transition:none!important;
        opacity:.6;
      }
      #arena.knife-perspective .target.hit { opacity:.35; }

    `;
    document.head.appendChild(style);
    distanceDisplay = document.createElement("div");
    distanceDisplay.className = "knife-distance-display";
    distanceDisplay.style.cssText = "position:absolute;right:12px;top:12px;z-index:9;background:#091a23cc;color:white;font:600 14px system-ui;padding:5px 9px;border-radius:6px;pointer-events:none";
    arena.appendChild(distanceDisplay);
    // Keep the reticle above the scene without relying on unknown HTML structure.
    crosshair.style.zIndex = "1050";
    crosshair.style.visibility = "visible";
    if (targetLayer) targetLayer.style.zIndex = "1010";
    if (knifeLayer) knifeLayer.style.zIndex = "1020";
    syncPerspectiveUI();
}
function syncPerspectiveUI() {
    if (perspectiveCanvas) perspectiveCanvas.style.display = perspectiveEnabled ? "block" : "none";
    if (distanceDisplay) distanceDisplay.style.display = perspectiveEnabled ? "block" : "none";
    // Hide flat background when perspective mode is in use, leaving existing targets/UI intact.
    arena.classList.toggle("knife-perspective", perspectiveEnabled);
    // Force the scene over old shield artwork. CSS from the webpage can otherwise
    // paint cover art on top even when its class name is unknown.
    if (perspectiveCanvas) perspectiveCanvas.style.zIndex = "1000";
    if (crosshair) crosshair.style.zIndex = perspectiveEnabled ? "1050" : "";
    if (audioHuntToggle) audioHuntToggle.disabled = !perspectiveEnabled;
}
function perspectiveProject(x, z, heightM) {
    const rect = arena.getBoundingClientRect();
    const w = rect.width || 800, h = rect.height || 450;
    const dx = x - cameraX, dz = z - cameraZ;
    const cos = Math.cos(cameraYaw), sin = Math.sin(cameraYaw);
    const right = dx*cos - dz*sin;
    const forward = dx*sin + dz*cos;
    if (forward <= 0.3) return null;
    const focal = (w / 2) / Math.tan(PERSPECTIVE_FOV_DEG*Math.PI/360);
    const sx = w/2 + (right / forward)*focal;
    const sy = h/2 - ((heightM-CAMERA_HEIGHT_M)/forward)*focal + Math.tan(cameraPitch)*focal;
    return {x:sx,y:sy,depth:forward,focal,w,h};
}
function renderPerspectiveScene() {
    if (!perspectiveEnabled || !perspectiveCanvas) return;
    const rect = arena.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (perspectiveCanvas.width !== w || perspectiveCanvas.height !== h) {
        perspectiveCanvas.width = w;
        perspectiveCanvas.height = h;
    }
    const c = perspectiveCanvas.getContext("2d");
    const focal = (w / 2) / Math.tan(PERSPECTIVE_FOV_DEG * Math.PI / 360);
    // The horizon is camera-relative, not fixed along world +Z.
    // This works for the entire 360-degree turn, including behind the spawn.
    const horizonY = h / 2 + Math.tan(cameraPitch) * focal;
    c.fillStyle = "#172b3e";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#293a35";
    c.fillRect(0, Math.max(0, horizonY), w, h - Math.max(0, horizonY));
    c.strokeStyle = "rgba(190,212,194,.28)";
    c.lineWidth = 1;

    const cos = Math.cos(cameraYaw);
    const sin = Math.sin(cameraYaw);
    const near = 0.5;
    function toCamera(wx, wz) {
        const dx = wx - cameraX;
        const dz = wz - cameraZ;
        return {right: dx * cos - dz * sin, forward: dx * sin + dz * cos};
    }
    function drawWorldGroundLine(x1, z1, x2, z2) {
        let a = toCamera(x1, z1);
        let b = toCamera(x2, z2);
        if (a.forward < near && b.forward < near) return;
        // Clip world line to the near plane so turning 180 degrees doesn't
        // create inverted lines or streaks from points behind the camera.
        if (a.forward < near) {
            const t = (near - a.forward) / (b.forward - a.forward);
            a = {right: a.right + t * (b.right - a.right), forward: near};
        } else if (b.forward < near) {
            const t = (near - b.forward) / (a.forward - b.forward);
            b = {right: b.right + t * (a.right - b.right), forward: near};
        }
        const ax = w / 2 + focal * a.right / a.forward;
        const bx = w / 2 + focal * b.right / b.forward;
        const ay = horizonY + focal * CAMERA_HEIGHT_M / a.forward;
        const by = horizonY + focal * CAMERA_HEIGHT_M / b.forward;
        if (![ax, bx, ay, by].every(Number.isFinite)) return;
        c.beginPath();
        c.moveTo(ax, ay);
        c.lineTo(bx, by);
        c.stroke();
    }
    // World-anchored grid covering every direction. The origin follows the
    // player in 5-meter increments, so walking does not cause grid jumping.
    const spacing = 5;
    const reach = 120;
    const minX = Math.floor((cameraX - reach) / spacing) * spacing;
    const maxX = Math.ceil((cameraX + reach) / spacing) * spacing;
    const minZ = Math.floor((cameraZ - reach) / spacing) * spacing;
    const maxZ = Math.ceil((cameraZ + reach) / spacing) * spacing;
    for (let x = minX; x <= maxX; x += spacing) {
        drawWorldGroundLine(x, minZ, x, maxZ);
    }
    for (let z = minZ; z <= maxZ; z += spacing) {
        drawWorldGroundLine(minX, z, maxX, z);
    }
    // No old 2D shield markers are drawn in the 3D scene.
}
function placePerspectiveTarget() {
    if (!perspectiveEnabled || !activeTarget) return;
    const t=activeTarget;
    const p=perspectiveProject(t.worldX,t.worldZ,ENEMY_HEIGHT_M*.53);
    if (!p || p.depth > 140 || p.x < -p.w*.3 || p.x > p.w*1.3) {
        t.element.style.display="none";
        distanceDisplay.textContent=isAudioHunt() ? "Listen for footsteps — turn to find the enemy" : "Target out of view";
        return;
    }
    t.element.style.display="";
    const desiredHeight=p.focal*ENEMY_HEIGHT_M/p.depth;
    const baselineHeight=t.element.offsetHeight || 90;
    const scale=Math.max(.035,Math.min(6,desiredHeight/baselineHeight));
    // Target CSS already uses left/top percentages; undo inherited offsets with inline transform.
    t.element.style.left=`${p.x/p.w*100}%`;
    t.element.style.top=`${p.y/p.h*100}%`;
    t.element.style.transform=`translate(-50%,-50%) scale(${scale})`;
    t.element.style.transformOrigin="center center";
    distanceDisplay.textContent=isAudioHunt() ? "Enemy in sight" : `Target: ${Math.round(Math.hypot(t.worldX-cameraX,t.worldZ-cameraZ))} m`;
}
function updatePerspectiveInput(moveX,moveY,aimX,aimY,deltaMs) {
    const dt=deltaMs/1000;
    const yawDelta=aimX*(getAimSpeed()/DEFAULT_AIM_SPEED)*VIEW_TURN_DEG_PER_SECOND*Math.PI/180*dt;
    cameraYaw+=yawDelta;
    cameraPitch=clamp(cameraPitch-aimY*(getAimSpeed()/DEFAULT_AIM_SPEED)*VIEW_TURN_DEG_PER_SECOND*Math.PI/180*dt,-1.1,1.1);
    const cos=Math.cos(cameraYaw),sin=Math.sin(cameraYaw);
    cameraX+=(moveX*cos-moveY*sin)*WALK_METERS_PER_SECOND*dt;
    cameraZ+=(-moveX*sin-moveY*cos)*WALK_METERS_PER_SECOND*dt;
    // Stick up (negative Y) moves camera forward (+Z), including rotated headings.
    renderPerspectiveScene();
    placePerspectiveTarget();
    updateAudioListener();
}

const WORLD_LIMIT_X = 18;
const WORLD_LIMIT_Y = 9;
const WORLD_VERTICAL_SPEED_FACTOR = 0.55;

// FPS-style aiming: the crosshair stays centered while the right stick
// moves the world behind it.
const AIM_WORLD_LIMIT_X = 48;
const AIM_WORLD_LIMIT_Y = 36;
const AIM_WORLD_SPEED_RATIO = 1.0;
// Vertical aiming starts at the 7/9 sensitivity ratio; tune after measuring in DMZ.
const AIM_WORLD_VERTICAL_SPEED_FACTOR = DMZ_VERTICAL_SENSITIVITY / DMZ_HORIZONTAL_SENSITIVITY;

const TARGET_SCALE = {
    large: "target-large",
    normal: "",
    small: "target-small",
};

const PEEK_COVERS = [
    { x: 18, y: 62 },
    { x: 50, y: 62 },
    { x: 82, y: 62 },
];

let activeGamepadIndex = null;
let animationId = null;
let startSequenceId = 0;
let countdownTimers = [];
let nextTargetTimer = null;
let knifeRecoveryTimer = null;
let hitMarkerTimer = null;
let lastFrameTime = null;
let lastR1Pressed = false;
let lastPsHomePressed = false;
let activeTarget = null;
let gameRunning = false;
let drillComplete = false;
let roundLocked = true;
let knifeIsReady = true;
let crosshairX = 50;
let crosshairY = 50;
let worldOffsetX = 0;
let worldOffsetY = 0;
let aimWorldOffsetX = 0;
let aimWorldOffsetY = 0;
let drillLength = "free";

let hits = 0;
let throwsMade = 0;
let escaped = 0;
let centerHits = 0;
let roundsCompleted = 0;
let streak = 0;
let bestStreak = 0;
let totalReactionMs = 0;
let reactionCount = 0;

let practicePaused = false;

const pressedKeys = new Set();

startBtn.addEventListener("click", startPractice);
fullscreenBtn.addEventListener("click", toggleFullscreen);
modeSelect.addEventListener("change", updateInputHelp);

// Universal WURD practice controls:
// D-pad Up starts/restarts this practice.
window.addEventListener("wurd:practice-start", () => {
    if (startBtn.disabled) return;
    startPractice();
});

// D-pad Down pauses/resumes this practice.
window.addEventListener("wurd:practice-pause", event => {
    if (!gameRunning || drillComplete) {
        practicePaused = false;

        // Do not leave the universal pause overlay open before the
        // countdown starts or after the practice has finished.
        if (window.WurdPracticeControls?.isPaused()) {
            window.WurdPracticeControls.setPaused(false);
        }
        return;
    }

    practicePaused = Boolean(event.detail?.paused);

    if (practicePaused) {
        // Prevent a held R1 or keyboard key from firing immediately
        // when the practice resumes.
        const gamepad = getActiveGamepad();
        lastR1Pressed = Boolean(gamepad?.buttons[R1_BUTTON_INDEX]?.pressed);
        pressedKeys.clear();
        return;
    }

    const pausedFor = Number(event.detail?.pausedFor) || 0;

    // The peek and stationary drills use absolute timestamps. Move
    // those timestamps forward so paused time does not count.
    if (activeTarget && pausedFor > 0) {
        activeTarget.spawnedAt += pausedFor;

        if (Number.isFinite(activeTarget.deadlineAt)) {
            activeTarget.deadlineAt += pausedFor;
        }
    }

    // Prevent one large movement frame immediately after resuming.
    lastFrameTime = null;
});

window.addEventListener("gamepadconnected", event => {
    activeGamepadIndex = event.gamepad.index;
    showControllerConnected(event.gamepad);
});

window.addEventListener("gamepaddisconnected", event => {
    if (activeGamepadIndex === event.gamepad.index) {
        activeGamepadIndex = null;
    }
    controllerStatus.textContent = "Controller disconnected.";
    controllerStatus.classList.remove("connected");
});

document.addEventListener("keydown", event => {
    if (modeSelect.value !== "keyboard") return;

    if (isAimKey(event.key) || event.code === "Space" || event.key.toLowerCase() === "r") {
        event.preventDefault();
    }

    if (isAimKey(event.key)) {
        pressedKeys.add(normalizeKey(event.key));
    }

    if (!event.repeat && (event.code === "Space" || event.key.toLowerCase() === "r")) {
        throwKnife();
    }
});

document.addEventListener("keyup", event => {
    if (modeSelect.value !== "keyboard") return;
    if (isAimKey(event.key)) {
        pressedKeys.delete(normalizeKey(event.key));
    }
});

arena.addEventListener("pointerdown", event => {
    if (modeSelect.value !== "keyboard" || !gameRunning || drillComplete) return;
    const rect = arena.getBoundingClientRect();
    crosshairX = clamp(((event.clientX - rect.left) / rect.width) * 100, 3, 97);
    crosshairY = clamp(((event.clientY - rect.top) / rect.height) * 100, 5, 95);
    renderCrosshair();
});

function startPractice() {
    if (isAudioHunt()) initializeFootstepAudio();
    const thisSequence = ++startSequenceId;

    practicePaused = false;
    if (window.WurdPracticeControls?.isPaused()) {
        window.WurdPracticeControls.setPaused(false);
    }

    clearAllTimers();
    stopAnimationLoop();
    clearTarget();
    knifeLayer.innerHTML = "";
    pendingKnifeFlight = null;

    gameRunning = false;
    drillComplete = false;
    roundLocked = true;
    knifeIsReady = true;
    lastR1Pressed = false;
    lastPsHomePressed = false;
    lastFrameTime = null;
    pressedKeys.clear();
    drillLength = drillLengthSelect.value;

    // Normalize and save the exact Aim Speed whenever practice starts.
    const aimSpeed = getAimSpeed();
    sensitivitySelect.value = String(aimSpeed);
    saveAimSpeed(aimSpeed);

    hits = 0;
    throwsMade = 0;
    escaped = 0;
    centerHits = 0;
    roundsCompleted = 0;
    streak = 0;
    bestStreak = 0;
    totalReactionMs = 0;
    reactionCount = 0;

    crosshairX = 50;
    crosshairY = 50;
    worldOffsetX = 0;
    worldOffsetY = 0;
    aimWorldOffsetX = 0;
    aimWorldOffsetY = 0;
    cameraX = 0; cameraZ = 0; cameraYaw = 0; cameraPitch = 0;
    nextFootstepAt = 0;
    if (isAudioHunt()) { initializeFootstepAudio(); updateAudioListener(); }
    syncPerspectiveUI();

    crosshairX = 50;
    crosshairY = 50;
    renderCrosshair();
    renderWorldOffset();
    renderPerspectiveScene();
    updateScoreboard();
    updateKnifeReady(true);
    hideHitMarker();

    gameArea.classList.remove("hidden");
    startBtn.disabled = true;
    startBtn.textContent = "Starting...";
    arena.focus({ preventScroll: true });

    // Start/Restart Practice should bring the gameplay area into view.
    // Wait one frame so the newly revealed game area affects page height first.
    requestAnimationFrame(() => {
        window.scrollTo({
            top: document.documentElement.scrollHeight,
            behavior: "smooth",
        });
    });

    logPracticeStart();
    runCountdown(thisSequence);
}

function runCountdown(sequenceId) {
    countdown.classList.remove("hidden");
    countdown.textContent = "3";
    setFeedback("Get ready. Move with the left stick, aim with the right stick, and hold/release R1 to throw.", "info");

    countdownTimers.push(setTimeout(() => {
        if (sequenceId !== startSequenceId) return;
        countdown.textContent = "2";
    }, 1000));

    countdownTimers.push(setTimeout(() => {
        if (sequenceId !== startSequenceId) return;
        countdown.textContent = "1";
    }, 2000));

    countdownTimers.push(setTimeout(() => {
        if (sequenceId !== startSequenceId) return;
        countdown.classList.add("hidden");
        countdown.textContent = "";
        gameRunning = true;
        roundLocked = false;
        startBtn.disabled = false;
        startBtn.textContent = "Restart Practice";
        startAnimationLoop();
        spawnNextTarget();
    }, 3000));
}

function spawnNextTarget() {
    if (!gameRunning || drillComplete) return;

    // A next-target timeout may expire while paused. Keep waiting
    // instead of creating a new target underneath the pause screen.
    if (practicePaused) {
        clearTimeout(nextTargetTimer);
        nextTargetTimer = setTimeout(spawnNextTarget, 100);
        return;
    }

    clearTarget();
    roundLocked = false;

    const selectedDrill = drillTypeSelect.value;
    const actualDrill = selectedDrill === "mixed"
        ? chooseRandom(["moving", "peek", "stationary"])
        : selectedDrill;

    const target = document.createElement("div");
    target.className = `target ${TARGET_SCALE[targetSizeSelect.value] || ""}`.trim();
    target.innerHTML = `
        <div class="target-head"></div>
        <div class="target-body"><div class="target-center"></div></div>
    `;
    targetLayer.appendChild(target);

    const now = performance.now();
    const speed = SPEED_SETTINGS[targetSpeedSelect.value] || SPEED_SETTINGS.normal;
    const sizePadding = targetSizeSelect.value === "large" ? 7 : targetSizeSelect.value === "small" ? 4 : 5;

    activeTarget = {
        element: target,
        kind: actualDrill,
        x: 50,
        y: 45,
        vx: 0,
        spawnedAt: now,
        deadlineAt: now + speed.visible,
        throwable: true,
        resolved: false,
        sizePadding,
        worldX: 0, worldZ: 20, worldVelocityX: 0, worldVelocityZ: 0,
    };

    if (actualDrill === "moving") {
        const fromLeft = Math.random() >= 0.5;
        activeTarget.x = fromLeft ? -7 : 107;
        activeTarget.y = randomBetween(25, 60);
        activeTarget.vx = (fromLeft ? 1 : -1) * speed.moving;
        activeTarget.deadlineAt = Number.POSITIVE_INFINITY;
        setFeedback("Moving target — track it, settle the aim, then release R1.", "info");
    } else if (actualDrill === "peek") {
        const cover = chooseRandom(PEEK_COVERS);
        const direction = cover.x < 40 ? 1 : cover.x > 60 ? -1 : (Math.random() > 0.5 ? 1 : -1);
        activeTarget.hiddenX = cover.x;
        activeTarget.exposedX = cover.x + direction * randomBetween(8.5, 11.5);
        activeTarget.x = activeTarget.hiddenX;
        activeTarget.y = cover.y;
        activeTarget.peekSlideMs = 230;
        activeTarget.peekHoldMs = speed.peekHold;
        activeTarget.peekTotalMs = activeTarget.peekSlideMs * 2 + activeTarget.peekHoldMs;
        activeTarget.deadlineAt = now + activeTarget.peekTotalMs;
        activeTarget.throwable = false;
        setFeedback("Quick peek — wait until the target clears cover, then throw.", "info");
    } else {
        activeTarget.x = randomBetween(12, 88);
        activeTarget.y = randomBetween(23, 59);
        activeTarget.deadlineAt = now + speed.visible;
        setFeedback("Target up — aim, hold R1, then release it to throw.", "info");
    }

    if (perspectiveEnabled) {
        const meters = chooseRandom(DISTANCES_M);
        // Sound Hunt spawns around all 360 degrees, with frequent rear targets.
        const angleFromView = isAudioHunt()
            ? (Math.random() < .6 ? (Math.random() < .5 ? -1 : 1) * randomBetween(115, 210)
                : randomBetween(-110, 110)) * Math.PI / 180
            : Math.atan2(randomBetween(-.32 * meters, .32 * meters), meters);
        const bearing = cameraYaw + angleFromView;
        activeTarget.worldX = cameraX + meters * Math.sin(bearing);
        activeTarget.worldZ = cameraZ + meters * Math.cos(bearing);
        const baseLateralSpeed = ({slow:2.4,normal:3.6,fast:5.0,elite:6.5}[targetSpeedSelect.value] || 2.4);
        const lateralSpeed = (Math.random() < .5 ? -1 : 1) * baseLateralSpeed * distanceMovementMultiplier(meters);
        activeTarget.worldVelocityX = actualDrill === "moving" ? lateralSpeed * Math.cos(bearing) : 0;
        activeTarget.worldVelocityZ = actualDrill === "moving" ? -lateralSpeed * Math.sin(bearing) : 0;
        if (isAudioHunt()) {
            // Every enemy must be findable and throwable, even if Peek was selected.
            activeTarget.kind = actualDrill === "stationary" ? "stationary" : "moving";
            activeTarget.throwable = true;
            activeTarget.deadlineAt = now + 14000;
            nextFootstepAt = now;
            setFeedback("Listen for footsteps. Turn with the right stick, locate the enemy, then release R1.", "info");
            initializeFootstepAudio();
            updateAudioListener();
        } else if (actualDrill === "peek") {
            activeTarget.peekStartX = activeTarget.worldX;
            activeTarget.peekSlideM = Math.min(1.8,meters*.12);
        }
        renderPerspectiveScene();
    }
    renderTarget();
}

function startAnimationLoop() {
    stopAnimationLoop();

    const loop = timestamp => {
        if (!gameRunning) return;

        // Keep the animation loop alive, but freeze aiming, target
        // movement, target deadlines, and controller throws.
        if (practicePaused) {
            lastFrameTime = timestamp;
            animationId = requestAnimationFrame(loop);
            return;
        }

        const deltaMs = lastFrameTime === null
            ? 0
            : Math.min(50, Math.max(0, timestamp - lastFrameTime));
        lastFrameTime = timestamp;

        updateInput(deltaMs);
        updateTarget(timestamp, deltaMs);
        updateKnifeFlight(deltaMs);
        tickFootsteps(timestamp);
        animationId = requestAnimationFrame(loop);
    };

    animationId = requestAnimationFrame(loop);
}

function stopAnimationLoop() {
    if (animationId !== null) {
        cancelAnimationFrame(animationId);
        animationId = null;
    }
    lastFrameTime = null;
}

function updateInput(deltaMs) {
    if (modeSelect.value === "keyboard") {
        const vector = getKeyboardAimVector();
        moveCrosshair(vector.x, vector.y, deltaMs);
        aimStatus.textContent = vector.x || vector.y ? "Keyboard aim: moving" : "Keyboard aim: ready";
        return;
    }

    const gamepad = getActiveGamepad();
    if (!gamepad) {
        controllerStatus.textContent = "No controller detected. Press a controller button.";
        controllerStatus.classList.remove("connected");
        r1Status.textContent = "R1: waiting for controller";
        return;
    }

    showControllerConnected(gamepad);

    // Return to the WURD homepage when the browser exposes the
    // DualSense PS/Home button as standard Gamepad button 16.
    const psHomePressed = Boolean(gamepad.buttons[PS_HOME_BUTTON_INDEX]?.pressed);

    if (psHomePressed && !lastPsHomePressed) {
        window.location.assign(WURD_HOME_URL);
        return;
    }

    lastPsHomePressed = psHomePressed;

    const rawMoveX = gamepad.axes[LEFT_STICK_X_AXIS] || 0;
    const rawMoveY = gamepad.axes[LEFT_STICK_Y_AXIS] || 0;
    const moveVector = applyRadialDeadzone(rawMoveX, rawMoveY, LEFT_STICK_MIN, LEFT_STICK_MAX);
    if (!perspectiveEnabled) moveWorld(moveVector.x, moveVector.y, deltaMs);

    const rawAimX = gamepad.axes[RIGHT_STICK_X_AXIS] || 0;
    const rawAimY = gamepad.axes[RIGHT_STICK_Y_AXIS] || 0;
    const aimVector = applyStandardAimCurve(applyRadialDeadzone(rawAimX, rawAimY, RIGHT_STICK_MIN, RIGHT_STICK_MAX));

    // Keep the cursor fixed in the center. Right-stick aiming moves the
    // world quickly behind the crosshair.
    crosshairX = 50;
    crosshairY = 50;
    renderCrosshair();
    if (perspectiveEnabled) updatePerspectiveInput(moveVector.x, moveVector.y, aimVector.x, aimVector.y, deltaMs);
    else moveAimWorld(aimVector.x, aimVector.y, deltaMs);

    const moveMagnitude = Math.hypot(moveVector.x, moveVector.y);
    const aimMagnitude = Math.hypot(aimVector.x, aimVector.y);

    if (moveMagnitude > 0.05 || aimMagnitude > 0.05) {
        aimStatus.textContent = `L move: ${moveVector.x.toFixed(2)}, ${moveVector.y.toFixed(2)} | R aim/world: ${aimVector.x.toFixed(2)}, ${aimVector.y.toFixed(2)}`;
    } else {
        aimStatus.textContent = "Crosshair locked center | Right stick moves world";
    }

    const r1Button = gamepad.buttons[R1_BUTTON_INDEX];
    const r1Pressed = Boolean(r1Button?.pressed || (r1Button?.value ?? 0) > 0.5);
    r1Status.textContent = r1Pressed ? "R1: pressed" : (knifeIsReady ? "R1: ready" : "R1: recovering");
    r1Status.classList.toggle("active", r1Pressed);

    // Throw only when R1 transitions from pressed to released.
    if (lastR1Pressed && !r1Pressed) {
        throwKnife();
    }

    lastR1Pressed = r1Pressed;
}

function moveCrosshair(x, y, deltaMs) {
    if (!gameRunning || drillComplete || deltaMs <= 0) return;

    const speed = getAimSpeed();
    crosshairX = clamp(crosshairX + x * speed * (deltaMs / 1000), 2.5, 97.5);
    crosshairY = clamp(crosshairY + y * speed * (deltaMs / 1000), 4, 96);
    renderCrosshair();
}


function moveWorld(x, y, deltaMs) {
    if (!gameRunning || drillComplete || deltaMs <= 0) return;

    const speed = getMoveSpeed();
    const seconds = deltaMs / 1000;

    // Moving the player right makes the world slide left, and vice versa.
    worldOffsetX = clamp(
        worldOffsetX - x * speed * seconds,
        -WORLD_LIMIT_X,
        WORLD_LIMIT_X
    );

    // Forward/back movement uses a smaller visual shift than strafing.
    worldOffsetY = clamp(
        worldOffsetY - y * speed * WORLD_VERTICAL_SPEED_FACTOR * seconds,
        -WORLD_LIMIT_Y,
        WORLD_LIMIT_Y
    );

    renderWorldOffset();
}

function moveAimWorld(x, y, deltaMs) {
    if (!gameRunning || drillComplete || deltaMs <= 0) return;

    const speed = getAimSpeed() * AIM_WORLD_SPEED_RATIO;
    const seconds = deltaMs / 1000;

    aimWorldOffsetX = clamp(
        aimWorldOffsetX - x * speed * seconds,
        -AIM_WORLD_LIMIT_X,
        AIM_WORLD_LIMIT_X
    );

    aimWorldOffsetY = clamp(
        aimWorldOffsetY - y * speed * AIM_WORLD_VERTICAL_SPEED_FACTOR * seconds,
        -AIM_WORLD_LIMIT_Y,
        AIM_WORLD_LIMIT_Y
    );

    renderWorldOffset();
}

function renderWorldOffset() {
    const rect = arena.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const combinedWorldX = worldOffsetX + aimWorldOffsetX;
    const combinedWorldY = worldOffsetY + aimWorldOffsetY;

    const x = (combinedWorldX / 100) * rect.width;
    const y = (combinedWorldY / 100) * rect.height;

    // Near objects/targets move the full amount. Far scenery moves less,
    // creating a light parallax effect that feels more FPS-like.
    arena.style.setProperty("--world-x", `${x}px`);
    arena.style.setProperty("--world-y", `${y}px`);
    arena.style.setProperty("--world-mid-x", `${x * 0.58}px`);
    arena.style.setProperty("--world-mid-y", `${y * 0.58}px`);
    arena.style.setProperty("--world-far-x", `${x * 0.28}px`);
    arena.style.setProperty("--world-far-y", `${y * 0.28}px`);
}

function updateTarget(timestamp, deltaMs) {
    if (!activeTarget || activeTarget.resolved || (roundLocked && !perspectiveEnabled)) return;

    if (activeTarget.kind === "moving") {
        if (perspectiveEnabled) {
            activeTarget.worldX += activeTarget.worldVelocityX*(deltaMs/1000);
            activeTarget.worldZ += activeTarget.worldVelocityZ*(deltaMs/1000);
            placePerspectiveTarget();
            if (isAudioHunt()) {
                return;
            }
            // In 3D, keep the enemy active even when it moves out of view.
            // The player can turn, chase, and knife it later.
            return;
        }
        activeTarget.x += activeTarget.vx * (deltaMs / 1000);
        renderTarget();

        if (activeTarget.x < -9 || activeTarget.x > 109) {
            handleTargetEscape("The moving target escaped.");
        }
        return;
    }

    if (activeTarget.kind === "peek") {
        const elapsed = timestamp - activeTarget.spawnedAt;
        const slide = activeTarget.peekSlideMs;
        const holdEnd = slide + activeTarget.peekHoldMs;

        if (elapsed < slide) {
            const progress = easeOut(clamp(elapsed / slide, 0, 1));
            activeTarget.x = lerp(activeTarget.hiddenX, activeTarget.exposedX, progress);
            activeTarget.throwable = progress >= 0.68;
        } else if (elapsed < holdEnd) {
            activeTarget.x = activeTarget.exposedX;
            activeTarget.throwable = true;
        } else if (elapsed < activeTarget.peekTotalMs) {
            const progress = easeIn(clamp((elapsed - holdEnd) / slide, 0, 1));
            activeTarget.x = lerp(activeTarget.exposedX, activeTarget.hiddenX, progress);
            activeTarget.throwable = progress <= 0.35;
        } else {
            if (perspectiveEnabled) {
                // In 3D, keep the peek target out and throwable instead of ending the round.
                activeTarget.x = activeTarget.exposedX;
                activeTarget.throwable = true;
            } else {
                handleTargetEscape("The target returned behind cover.");
                return;
            }
        }

        if (perspectiveEnabled) {
            const t = activeTarget;
            // Move in/out of cover along the actual X axis, using original peek timings.
            const slideFraction=(t.worldZ/20);
            t.worldX=t.peekStartX+(t.x-t.hiddenX)/10*t.peekSlideM*slideFraction;
        }
        renderTarget();
        return;
    }

    if (timestamp >= activeTarget.deadlineAt) {
        if (!perspectiveEnabled) {
            handleTargetEscape("Too slow — the target dropped.");
        }
    }
}

function throwKnife() {
    if (practicePaused || !gameRunning || drillComplete || roundLocked || !activeTarget || activeTarget.resolved) return;

    if (!knifeIsReady) {
        setFeedback("Knife is still recovering. Do not spam R1.", "bad");
        return;
    }

    roundLocked = true;
    throwsMade += 1;
    updateKnifeReady(false);
    animateKnifeThrow();

    const reactionMs = Math.max(0, Math.round(performance.now() - activeTarget.spawnedAt));
    totalReactionMs += reactionMs;
    reactionCount += 1;

    if (perspectiveEnabled) {
        // Capture the aim and camera AT RELEASE, not when the knife arrives.
        // The world and enemy continue to move during flight.
        const dx = activeTarget.worldX - cameraX;
        const dz = activeTarget.worldZ - cameraZ;
        const distance = Math.hypot(dx, dz);
        pendingKnifeFlight = {
            target: activeTarget,
            elapsedMs: 0,
            durationMs: Math.max(45, distance / KNIFE_FLIGHT_SPEED_MPS * 1000),
            cameraX, cameraZ, cameraYaw, cameraPitch,
            aimX: crosshairX, aimY: crosshairY,
            reactionMs,
            throwable: activeTarget.throwable,
        };
        return;
    }

    const hitResult = evaluateHit();

    if (!activeTarget.throwable) {
        handleThrowResult(false, false, reactionMs, "Too early — the target was still behind cover.");
    } else if (hitResult.hit) {
        handleThrowResult(true, hitResult.center, reactionMs, hitResult.center
            ? `Center hit — ${reactionMs} ms!`
            : `Hit — ${reactionMs} ms.`);
    } else {
        handleThrowResult(false, false, reactionMs, "Miss. Settle the crosshair before releasing R1.");
    }
}

// Evaluate the enemy at IMPACT against the knife's original launch ray.
// Turning the camera after throwing does not steer an already-thrown knife.
function updateKnifeFlight(deltaMs) {
    const flight = pendingKnifeFlight;
    if (!flight) return;
    if (!activeTarget || activeTarget !== flight.target || activeTarget.resolved) {
        pendingKnifeFlight = null;
        return;
    }
    flight.elapsedMs += deltaMs;
    if (flight.elapsedMs < flight.durationMs) return;
    pendingKnifeFlight = null;

    const t = flight.target;
    const rect = arena.getBoundingClientRect();
    const w = rect.width || 800;
    const h = rect.height || 450;
    const focal = (w / 2) / Math.tan(PERSPECTIVE_FOV_DEG * Math.PI / 360);
    const dx = t.worldX - flight.cameraX;
    const dz = t.worldZ - flight.cameraZ;
    const cos = Math.cos(flight.cameraYaw), sin = Math.sin(flight.cameraYaw);
    const right = dx * cos - dz * sin;
    const forward = dx * sin + dz * cos;
    const valid = forward > 0.3;
    const sx = valid ? w / 2 + focal * right / forward : -999999;
    const sy = valid ? h / 2 - ((ENEMY_HEIGHT_M * .53 - CAMERA_HEIGHT_M) / forward) * focal + Math.tan(flight.cameraPitch) * focal : -999999;
    const aimPX = flight.aimX / 100 * w;
    const aimPY = flight.aimY / 100 * h;
    // Use the same target silhouette proportions as the 2D hit test.
    const size = valid ? focal * ENEMY_HEIGHT_M / forward : 0;
    const rx = Math.max(1, size * .47 * .48);
    const ry = Math.max(1, size * .49);
    const distance = Math.hypot((aimPX - sx) / rx, (aimPY - sy) / ry);
    const didHit = valid && distance <= 1 && flight.throwable;
    const center = didHit && distance <= .27;
    const reactionMs = flight.reactionMs;
    if (!flight.throwable) {
        handleThrowResult(false, false, reactionMs, "Too early — the target was still behind cover.");
    } else if (didHit) {
        handleThrowResult(true, center, reactionMs, center ? "Center hit — lead throw!" : "Hit — lead throw!");
    } else {
        handleThrowResult(false, false, reactionMs, "Miss — lead the moving enemy farther ahead.");
    }
}

function evaluateHit() {
    if (!activeTarget?.element) return { hit: false, center: false };

    const arenaRect = arena.getBoundingClientRect();
    const targetRect = activeTarget.element.getBoundingClientRect();
    if (perspectiveEnabled && activeTarget.element.style.display === "none") return {hit:false,center:false};
    const aimX = arenaRect.left + (crosshairX / 100) * arenaRect.width;
    const aimY = arenaRect.top + (crosshairY / 100) * arenaRect.height;
    const targetCenterX = targetRect.left + targetRect.width / 2;
    const targetCenterY = targetRect.top + targetRect.height * 0.53;

    const radiusX = targetRect.width * 0.47;
    const radiusY = targetRect.height * 0.49;
    const normalizedX = (aimX - targetCenterX) / radiusX;
    const normalizedY = (aimY - targetCenterY) / radiusY;
    const distance = Math.hypot(normalizedX, normalizedY);

    return {
        hit: distance <= 1,
        center: distance <= 0.27,
    };
}

function handleThrowResult(didHit, wasCenter, reactionMs, message) {
    if (!activeTarget) return;

    // In 3D, a missed throw should NOT remove the enemy.
    // Keep the same target alive so the player can try again.
    if (perspectiveEnabled && !didHit) {
        activeTarget.resolved = false;
        placePerspectiveTarget();
        activeTarget.element.style.animation = "none";
        activeTarget.element.style.transition = "none";
        streak = 0;
        activeTarget.element.classList.add("missed");
        playSound(wrongSound);
        setFeedback(message + " Enemy still active — throw again.", "bad");
        updateScoreboard();

        clearTimeout(nextTargetTimer);
        nextTargetTimer = setTimeout(() => {
            if (!activeTarget || activeTarget.resolved || drillComplete) return;
            activeTarget.element.classList.remove("missed");
            roundLocked = false;
            setFeedback("Enemy still active — reacquire and throw again.", "info");
        }, Math.max(220, KNIFE_RECOVERY_MS));
        return;
    }

    activeTarget.resolved = true;
    roundsCompleted += 1;

    // In the original 2D page, hit/miss CSS animates target transforms.
    // Keep the exact projected position and scale after the throw in 3D.
    if (perspectiveEnabled) {
        placePerspectiveTarget();
        activeTarget.element.style.animation = "none";
        activeTarget.element.style.transition = "none";
    }

    if (didHit) {
        hits += 1;
        streak += 1;
        bestStreak = Math.max(bestStreak, streak);
        activeTarget.element.classList.add("hit");
        if (wasCenter) centerHits += 1;
        showHitMarker(wasCenter);
        playSound(perfectSound);
        setFeedback(message, "good");
    } else {
        streak = 0;
        activeTarget.element.classList.add("missed");
        playSound(wrongSound);
        setFeedback(message, "bad");
    }

    updateScoreboard();

    if (shouldFinishDrill()) {
        nextTargetTimer = setTimeout(finishPractice, 650);
    } else {
        nextTargetTimer = setTimeout(spawnNextTarget, NEXT_TARGET_DELAY_MS);
    }
}

function handleTargetEscape(message) {
    if (!activeTarget || activeTarget.resolved || roundLocked) return;

    roundLocked = true;
    activeTarget.resolved = true;
    escaped += 1;
    roundsCompleted += 1;
    streak = 0;
    activeTarget.element.classList.add("escaped");
    playSound(wrongSound);
    setFeedback(message, "bad");
    updateScoreboard();

    if (shouldFinishDrill()) {
        nextTargetTimer = setTimeout(finishPractice, 650);
    } else {
        nextTargetTimer = setTimeout(spawnNextTarget, NEXT_TARGET_DELAY_MS);
    }
}

function finishPractice() {
    // A finish timeout may expire while paused. Finish only after
    // the player resumes.
    if (practicePaused) {
        clearTimeout(nextTargetTimer);
        nextTargetTimer = setTimeout(finishPractice, 100);
        return;
    }

    gameRunning = false;
    drillComplete = true;
    practicePaused = false;
    roundLocked = true;
    stopAnimationLoop();
    clearTarget();
    updateKnifeReady(true);

    const accuracy = throwsMade > 0 ? Math.round((hits / throwsMade) * 100) : 0;
    const averageReaction = reactionCount > 0 ? Math.round(totalReactionMs / reactionCount) : null;

    setFeedback(
        `Complete: ${hits} hits, ${accuracy}% accuracy, best streak ${bestStreak}. Press Restart Practice to go again.`,
        "good"
    );

    logPracticeResult({ accuracy, averageReaction });
}

function shouldFinishDrill() {
    if (drillLength === "free") return false;
    const targetCount = parseInt(drillLength, 10);
    return Number.isFinite(targetCount) && roundsCompleted >= targetCount;
}

function animateKnifeThrow() {
    crosshair.classList.add("throwing");
    setTimeout(() => crosshair.classList.remove("throwing"), 160);

    const knife = document.createElement("div");
    knife.className = "knife-projectile";
    knifeLayer.appendChild(knife);

    const dx = crosshairX - 50;
    const dy = crosshairY - 91;
    const angle = Math.atan2(dy, dx) * (180 / Math.PI) + 90;

    requestAnimationFrame(() => {
        knife.style.left = `${crosshairX}%`;
        knife.style.top = `${crosshairY}%`;
        knife.style.transform = `translate(-50%, -50%) rotate(${angle + 480}deg)`;
        knife.style.opacity = "0";
    });

    setTimeout(() => knife.remove(), 260);
}

function updateKnifeReady(isReady) {
    knifeIsReady = isReady;
    clearTimeout(knifeRecoveryTimer);

    if (isReady) {
        knifeReady.classList.add("ready");
        knifeReady.classList.remove("recovering");
        knifeReadyText.textContent = "Knife ready — hold R1, release to throw";
        return;
    }

    knifeReady.classList.remove("ready");
    knifeReady.classList.add("recovering");
    knifeReadyText.textContent = "Recovering knife...";

    const finishKnifeRecovery = () => {
        // Do not change the knife state underneath the pause screen.
        if (practicePaused) {
            knifeRecoveryTimer = setTimeout(finishKnifeRecovery, 100);
            return;
        }

        knifeIsReady = true;
        knifeReady.classList.add("ready");
        knifeReady.classList.remove("recovering");
        knifeReadyText.textContent = "Knife ready — hold R1, release to throw";
    };

    knifeRecoveryTimer = setTimeout(finishKnifeRecovery, KNIFE_RECOVERY_MS);
}

function showHitMarker(wasCenter) {
    hideHitMarker();
    hitMarker.style.left = `${crosshairX}%`;
    hitMarker.style.top = `${crosshairY}%`;
    hitMarker.classList.toggle("center-hit", wasCenter);
    hitMarker.classList.remove("hidden");

    hitMarkerTimer = setTimeout(hideHitMarker, 260);
}

function hideHitMarker() {
    clearTimeout(hitMarkerTimer);
    hitMarker.classList.add("hidden");
    hitMarker.classList.remove("center-hit");
}

function renderCrosshair() {
    crosshair.style.left = `${crosshairX}%`;
    crosshair.style.top = `${crosshairY}%`;
}

function renderTarget() {
    if (!activeTarget?.element) return;
    activeTarget.element.style.left = `${activeTarget.x}%`;
    activeTarget.element.style.top = `${activeTarget.y}%`;
    if (perspectiveEnabled) placePerspectiveTarget();
}

function clearTarget() {
    if (activeTarget?.element) {
        activeTarget.element.remove();
    }
    targetLayer.innerHTML = "";
    activeTarget = null;
}

function updateScoreboard() {
    const accuracy = throwsMade > 0 ? Math.round((hits / throwsMade) * 100) : 0;
    const averageReaction = reactionCount > 0 ? Math.round(totalReactionMs / reactionCount) : null;

    hitsEl.textContent = String(hits);
    throwsEl.textContent = String(throwsMade);
    accuracyEl.textContent = `${accuracy}%`;
    escapedEl.textContent = String(escaped);
    averageReactionEl.textContent = averageReaction === null ? "--" : `${averageReaction} ms`;
    centerHitsEl.textContent = String(centerHits);
    streakEl.textContent = String(streak);
    bestStreakEl.textContent = String(bestStreak);
    roundsCompletedEl.textContent = String(roundsCompleted);
    roundGoalEl.textContent = drillLength === "free" ? "" : ` / ${drillLength}`;
}

function updateInputHelp() {
    const keyboardMode = modeSelect.value === "keyboard";
    keyboardHelp.classList.toggle("hidden", !keyboardMode);

    if (keyboardMode) {
        controllerStatus.textContent = "Keyboard test mode selected.";
        controllerStatus.classList.remove("connected");
        r1Status.textContent = "Throw: Space or R";
        return;
    }

    const gamepad = getActiveGamepad();
    if (gamepad) {
        showControllerConnected(gamepad);
    } else {
        controllerStatus.textContent = "Waiting for controller...";
        controllerStatus.classList.remove("connected");
    }
    r1Status.textContent = "R1: ready";
}

function showControllerConnected(gamepad) {
    // Avoid DOM rewrites every animation frame (60+ times/sec). A long
    // gamepad ID changing layout can cause visible full-page flickering.
    // Keep the label compact and do not change it unless the device changes.
    const gamepadLabel = /dualsense|wireless controller/i.test(gamepad.id)
        ? "DualSense" : gamepad.id;
    const nextStatus = `Controller: ${gamepadLabel} connected`;
    if (controllerStatus.textContent !== nextStatus) {
        controllerStatus.textContent = nextStatus;
    }
    if (!controllerStatus.classList.contains("connected")) {
        controllerStatus.classList.add("connected");
    }
}

function getActiveGamepad() {
    const gamepads = navigator.getGamepads ? navigator.getGamepads() : [];

    if (activeGamepadIndex !== null && gamepads[activeGamepadIndex]) {
        return gamepads[activeGamepadIndex];
    }

    for (const gamepad of gamepads) {
        if (gamepad) {
            activeGamepadIndex = gamepad.index;
            return gamepad;
        }
    }

    return null;
}

function getKeyboardAimVector() {
    let x = 0;
    let y = 0;

    if (pressedKeys.has("a") || pressedKeys.has("arrowleft")) x -= 1;
    if (pressedKeys.has("d") || pressedKeys.has("arrowright")) x += 1;
    if (pressedKeys.has("w") || pressedKeys.has("arrowup")) y -= 1;
    if (pressedKeys.has("s") || pressedKeys.has("arrowdown")) y += 1;

    const magnitude = Math.hypot(x, y);
    return magnitude > 1 ? { x: x / magnitude, y: y / magnitude } : { x, y };
}

function isAimKey(key) {
    return ["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"]
        .includes(normalizeKey(key));
}

function normalizeKey(key) {
    return String(key).toLowerCase();
}

function applyRadialDeadzone(x, y, deadzone, maximum = 1) {
    const magnitude = Math.hypot(x, y);
    if (magnitude <= deadzone) return { x: 0, y: 0 };
    const normalizedMagnitude = clamp((magnitude - deadzone) / (maximum - deadzone), 0, 1);
    const scale = normalizedMagnitude / magnitude;
    return { x: x * scale, y: y * scale };
}

function applyStandardAimCurve(vector) {
    const magnitude = Math.hypot(vector.x, vector.y);
    if (magnitude === 0) return vector;
    const curvedMagnitude = Math.pow(clamp(magnitude, 0, 1), STANDARD_AIM_CURVE_EXPONENT);
    const scale = curvedMagnitude / magnitude;
    return { x: vector.x * scale, y: vector.y * scale };
}

function getMoveSpeed() {
    const value = Number(moveSpeedInput?.value);
    return Number.isFinite(value) && value >= MIN_MOVE_SPEED && value <= MAX_MOVE_SPEED
        ? value : DEFAULT_MOVE_SPEED;
}

function setupMoveSpeedControl() {
    if (!sensitivitySelect?.parentElement) return;
    const container = document.createElement("div");
    container.style.cssText = "margin-top:8px; display:flex; flex-wrap:wrap; align-items:center; gap:8px;";
    const label = document.createElement("label");
    label.textContent = "Left Stick Move Speed (DMZ calibration): ";
    moveSpeedInput = document.createElement("input");
    moveSpeedInput.type = "number";
    moveSpeedInput.min = String(MIN_MOVE_SPEED);
    moveSpeedInput.max = String(MAX_MOVE_SPEED);
    moveSpeedInput.step = "5";
    moveSpeedInput.style.cssText = "width:90px; padding:5px;";
    try {
        const stored = Number(localStorage.getItem(MOVE_SPEED_STORAGE_KEY));
        moveSpeedInput.value = String(Number.isFinite(stored) && stored >= MIN_MOVE_SPEED && stored <= MAX_MOVE_SPEED ? stored : DEFAULT_MOVE_SPEED);
    } catch {
        moveSpeedInput.value = String(DEFAULT_MOVE_SPEED);
    }
    moveSpeedInput.addEventListener("change", () => {
        moveSpeedInput.value = String(getMoveSpeed());
        try { localStorage.setItem(MOVE_SPEED_STORAGE_KEY, moveSpeedInput.value); } catch { /* storage disabled */ }
    });
    label.appendChild(moveSpeedInput);
    container.appendChild(label);
    const note = document.createElement("small");
    note.textContent = "Right stick uses Aim Speed above (H:9 / V:7, Standard-style curve). Left stick is separate. Speeds are estimates until calibrated against DMZ.";
    container.appendChild(note);
    sensitivitySelect.parentElement.insertAdjacentElement("afterend", container);
}

function toggleFullscreen() {
    if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
        return;
    }

    arena.requestFullscreen().catch(error => {
        console.log("Fullscreen failed:", error);
    });
}

function setFeedback(message, type) {
    feedback.textContent = message;
    feedback.className = `feedback ${type || "info"}`;
}

function playSound(sound) {
    if (volumePercent === 0) return;
    sound.currentTime = 0;
    sound.play().catch(error => {
        console.log("Practice sound failed:", error);
    });
}

function logPracticeStart() {
    fetch("/api/knife-practice-start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            mode: modeSelect.value,
            drillType: drillTypeSelect.value,
            targetSpeed: targetSpeedSelect.value,
            targetSize: targetSizeSelect.value,
            sensitivity: String(getAimSpeed()),
            aimSpeed: getAimSpeed(),
            drillLength: drillLengthSelect.value,
        }),
    }).catch(error => {
        console.log("Knife practice start tracking failed:", error);
    });
}

function logPracticeResult({ accuracy, averageReaction }) {
    fetch("/api/knife-practice-result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            mode: modeSelect.value,
            drillType: drillTypeSelect.value,
            targetSpeed: targetSpeedSelect.value,
            targetSize: targetSizeSelect.value,
            sensitivity: String(getAimSpeed()),
            aimSpeed: getAimSpeed(),
            drillLength: drillLengthSelect.value,
            hits,
            throws: throwsMade,
            escaped,
            centerHits,
            roundsCompleted,
            accuracy,
            averageReaction,
            bestStreak,
        }),
    }).catch(error => {
        console.log("Knife practice result tracking failed:", error);
    });
}

function clearAllTimers() {
    countdownTimers.forEach(timer => clearTimeout(timer));
    countdownTimers = [];
    clearTimeout(nextTargetTimer);
    clearTimeout(knifeRecoveryTimer);
    clearTimeout(hitMarkerTimer);
    nextTargetTimer = null;
    knifeRecoveryTimer = null;
    hitMarkerTimer = null;
}

function setupAimSpeedControl() {
    if (!sensitivitySelect) return;

    // Make the HTML input honor the higher limit, even if the template still says 500.
    sensitivitySelect.max = String(MAX_AIM_SPEED);
    // Restore the exact Aim Speed last used in this browser.
    sensitivitySelect.value = String(loadSavedAimSpeed(DEFAULT_AIM_SPEED));

    const saveCurrentValue = () => {
        const speed = getAimSpeed();
        sensitivitySelect.value = String(speed);
        saveAimSpeed(speed);
    };

    sensitivitySelect.addEventListener("change", saveCurrentValue);
    sensitivitySelect.addEventListener("blur", saveCurrentValue);
}

function getAimSpeed() {
    const value = Number(sensitivitySelect?.value);
    if (!Number.isFinite(value)) return DEFAULT_AIM_SPEED;
    return Math.round(clamp(value, MIN_AIM_SPEED, MAX_AIM_SPEED));
}

function loadSavedAimSpeed(fallback = DEFAULT_AIM_SPEED) {
    try {
        const saved = Number(localStorage.getItem(AIM_SPEED_STORAGE_KEY));
        if (Number.isFinite(saved) && saved >= MIN_AIM_SPEED && saved <= MAX_AIM_SPEED) {
            return Math.round(saved);
        }
    } catch (error) {
        console.log("Could not load saved knife aim speed:", error);
    }

    return Math.round(clamp(fallback, MIN_AIM_SPEED, MAX_AIM_SPEED));
}

function saveAimSpeed(speed) {
    try {
        localStorage.setItem(AIM_SPEED_STORAGE_KEY, String(speed));
    } catch (error) {
        console.log("Could not save knife aim speed:", error);
    }
}

function chooseRandom(items) {
    return items[Math.floor(Math.random() * items.length)];
}

function randomBetween(minimum, maximum) {
    return minimum + Math.random() * (maximum - minimum);
}

function lerp(start, end, progress) {
    return start + (end - start) * progress;
}

function easeOut(value) {
    return 1 - Math.pow(1 - value, 3);
}

function easeIn(value) {
    return value * value * value;
}

function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
}

window.addEventListener("resize", renderWorldOffset);
document.addEventListener("fullscreenchange", renderWorldOffset);

setupPerspectiveUI();
setupKnifeAudioUI();
setupAimSpeedControl();
setupMoveSpeedControl();
renderCrosshair();
renderWorldOffset();
updateScoreboard();
updateInputHelp();


window.addEventListener("wurd:practice-stop", () => {
    ++startSequenceId; gameRunning=false; drillComplete=true; practicePaused=false; roundLocked=true;
    clearAllTimers(); stopAnimationLoop(); clearTarget(); pendingKnifeFlight=null; pressedKeys.clear();
    for(const voice of activeFootstepVoices) { try { voice.stop?.(); } catch {} }
    knifeLayer.innerHTML=""; countdown.classList.add("hidden"); hideHitMarker(); updateKnifeReady(true);
    startBtn.disabled=false; startBtn.textContent="Start Practice"; gameArea.classList.add("hidden");
});

// Load shared controls if the template has not already included them.
if (!window.WurdPracticeControls && !document.querySelector('script[src*="practice_controls.js"]')) {
    const shared = document.createElement("script"); shared.src = "/static/practice_controls.js"; document.head.appendChild(shared);
}
