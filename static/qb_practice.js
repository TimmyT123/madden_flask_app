// VERSION 4: Universal D-pad stop/settings.
// WURD QB Passing Practice v3 — randomized bullet / touch / lob passes
// Mobile refresh-rate fix: moving meter now uses elapsed time instead of movement-per-frame.
// Modified section: animation/gameLoop timing (originally around lines 304-337).

const modeSelect = document.getElementById("modeSelect");
const startBtn = document.getElementById("startBtn");
const gameArea = document.getElementById("gameArea");
const targetButton = document.getElementById("targetButton");
const movingLine = document.getElementById("movingLine");
const feedback = document.getElementById("feedback");
const scoreEl = document.getElementById("score");
const attemptsEl = document.getElementById("attempts");
const accuracyEl = document.getElementById("accuracy");
const drillLengthSelect = document.getElementById("drillLengthSelect");
const speedSelect = document.getElementById("speedSelect");

// New display element. The tempoBtn fallback lets the current HTML keep working
// until you replace the old button with a normal display element.
const tempoDisplay =
    document.getElementById("tempoDisplay") ||
    document.getElementById("tempoBtn");

const perfectSound = new Audio("/static/sounds/perfect.mp3");
perfectSound.volume = 0.6;

const wrongSound = new Audio("/static/sounds/wrong.mp3");
wrongSound.volume = 0.5;

const knockSound = new Audio("/static/sounds/knock.mp3");
knockSound.volume = 0.40;

// Tempo is controlled manually now.
// A larger millisecond value is slower; a smaller value is faster.
const SLOWEST_TEMPO_MS = 1500;
const FASTEST_TEMPO_MS = 950;
const TEMPO_STEP_MS = 10;
const STARTING_TEMPO_MS = 1200;

const PS_HOME_BUTTON_INDEX = 16;
const WURD_HOME_URL = "/";

const L2_BUTTON = 6;
const R2_BUTTON = 7;

let tempoMs = STARTING_TEMPO_MS;
let tempoTimerId = null;
let lastKnockTime = 0;
let pressedOnBeat = false;
let beatWindowMs = 400;

// Weighted pass selection: bullet 65%, touch 25%, lob 10%.
// The zones reflect a long hold, medium hold, and quick tap respectively.
const PASS_TYPES = [
    { id: "bullet", label: "BULLET", weight: 65, min: 68, max: 80, cue: "Hold longer" },
    { id: "touch", label: "TOUCH", weight: 25, min: 34, max: 49, cue: "Medium hold" },
    { id: "lob", label: "LOB", weight: 10, min: 9, max: 25, cue: "Quick tap" }
];

let currentPassType = PASS_TYPES[0];
let currentTarget = null;

// The pass cue is created in JavaScript, so the current HTML can still load.
const passTypeDisplay = document.createElement("div");
passTypeDisplay.id = "passTypeDisplay";
passTypeDisplay.setAttribute("aria-live", "polite");
passTypeDisplay.style.cssText = "font-size:1.3rem;font-weight:800;text-align:center;margin:8px 0;letter-spacing:0.04em";
targetButton.insertAdjacentElement("afterend", passTypeDisplay);

function choosePassType() {
    const totalWeight = PASS_TYPES.reduce((sum, type) => sum + type.weight, 0);
    let draw = Math.random() * totalWeight;
    for (const type of PASS_TYPES) {
        draw -= type.weight;
        if (draw < 0) return type;
    }
    return PASS_TYPES[0];
}

// Create a visibly green release region on the same track as the moving line.
// This is built in JS, so the existing HTML does not need a new element.
const meterTrack = movingLine.parentElement;
let releaseZone = document.getElementById("wurdReleaseZone");
if (!releaseZone && meterTrack) {
    releaseZone = document.createElement("div");
    releaseZone.id = "wurdReleaseZone";
    // Absolute positioning is relative to the meter track, not the page.
    if (window.getComputedStyle(meterTrack).position === "static") {
        meterTrack.style.position = "relative";
    }
    releaseZone.style.cssText = [
        "position:absolute", "top:0", "bottom:0", "height:100%",
        "box-sizing:border-box", "background:rgba(34,197,94,0.48)",
        "border-left:2px solid #16a34a", "border-right:2px solid #16a34a",
        "pointer-events:none", "z-index:1"
    ].join(";");
    meterTrack.insertBefore(releaseZone, movingLine);
    movingLine.style.zIndex = "2";
}

function updatePassTypeCue() {
    passTypeDisplay.textContent = `${currentPassType.label} PASS — ${currentPassType.cue}`;
    if (releaseZone) {
        releaseZone.style.left = currentPassType.min + "%";
        releaseZone.style.width = (currentPassType.max - currentPassType.min) + "%";
    }
    // Hide an older fixed target zone, if one exists, to prevent two targets.
    const oldZone = document.querySelector("#targetZone, .target-zone, #perfectZone, .perfect-zone");
    if (oldZone && oldZone !== releaseZone) oldZone.style.display = "none";
}

let linePosition = 0;
let lineSpeed = 4.4;
let gameRunning = false;
let animationId = null;
let lastAnimationTimestamp = null;
let lineMoving = false;
let practicePaused = false;
let nextRoundTimerId = null;

let drillLength = "free";
let drillComplete = false;

let score = 0;
let attempts = 0;

let pressedCorrectButton = false;
let lastControllerButtons = [];
let roundLocked = false;
let startSequenceId = 0;

let lastPsHomePressed = false;

// R1/RB remains a drill target. L2/R2 (LT/RT) are reserved for tempo control.
const ps5Buttons = [
    { label: "△", key: "w", controllerButton: 3, className: "symbol-triangle" },
    { label: "□", key: "a", controllerButton: 2, className: "symbol-square" },
    { label: "X", key: "s", controllerButton: 0, className: "symbol-x" },
    { label: "O", key: "d", controllerButton: 1, className: "symbol-circle" },
    { label: "R1", key: "e", controllerButton: 5, className: "symbol-r1" },
];

const xboxButtons = [
    { label: "Y", key: "w", controllerButton: 3, className: "symbol-triangle" },
    { label: "X", key: "a", controllerButton: 2, className: "symbol-square" },
    { label: "A", key: "s", controllerButton: 0, className: "symbol-x" },
    { label: "B", key: "d", controllerButton: 1, className: "symbol-circle" },
    { label: "RB", key: "e", controllerButton: 5, className: "symbol-r1" },
];

startBtn.addEventListener("click", startGame);

// Universal WURD practice controls:
// D-pad Up starts or restarts this practice.
window.addEventListener("wurd:practice-start", () => {
    if (startBtn.disabled) return;
    startGame();
});

// D-pad Down pauses or resumes this practice.
window.addEventListener("wurd:practice-pause", event => {
    if (!gameRunning || drillComplete) {
        practicePaused = false;

        // Do not leave the universal pause overlay visible during
        // the countdown or after the drill has ended.
        if (window.WurdPracticeControls?.isPaused()) {
            window.WurdPracticeControls.setPaused(false);
        }
        return;
    }

    practicePaused = Boolean(event.detail?.paused);

    if (practicePaused) {
        // Freeze the beat and prevent held buttons from being treated
        // as new presses when the drill resumes.
        stopTempo();

        const gamepads = navigator.getGamepads ? navigator.getGamepads() : [];
        const gamepad = gamepads[0];

        if (gamepad) {
            gamepad.buttons.forEach((button, index) => {
                lastControllerButtons[index] = Boolean(button?.pressed);
            });
        }

        return;
    }

    // Restart the beat cleanly after resuming. The next knock begins
    // a new timing window, so paused time cannot count against the user.
    startTempo();
});

// Keyboard equivalents for tempo control:
// Left Arrow = slower, Right Arrow = faster.
// E remains available for the R1/RB drill target.
document.addEventListener("keydown", function(event) {
    if (!gameRunning || drillComplete || practicePaused) return;

    const mode = modeSelect.value;
    if (!mode.startsWith("keyboard")) return;

    if (event.key === "ArrowLeft") {
        event.preventDefault();
        decreaseTempo();
        return;
    }

    if (event.key === "ArrowRight") {
        event.preventDefault();
        increaseTempo();
        return;
    }

    const key = event.key.toLowerCase();
    const validKeys = getButtonSet().map(button => button.key);
    if (!validKeys.includes(key)) return;

    if (currentTarget && key === currentTarget.key && !pressedCorrectButton) {
        pressedCorrectButton = true;
        pressedOnBeat = isOnBeat();
        lineMoving = true;

        if (!pressedOnBeat) {
            feedback.textContent = "Good button, but missed the knock!";
        } else {
            feedback.textContent = `${currentPassType.label}: release in its target zone!`;
        }
    } else if (currentTarget && key !== currentTarget.key) {
        wrongButton();
    }
});

document.addEventListener("keyup", function(event) {
    if (!gameRunning || practicePaused) return;

    const mode = modeSelect.value;
    if (!mode.startsWith("keyboard")) return;

    const key = event.key.toLowerCase();

    if (currentTarget && key === currentTarget.key && pressedCorrectButton) {
        checkRelease();
    }
});

function startGame() {
    const thisStartSequence = ++startSequenceId;

    practicePaused = false;

    if (window.WurdPracticeControls?.isPaused()) {
        window.WurdPracticeControls.setPaused(false);
    }

    stopTempo();
    clearTimeout(nextRoundTimerId);
    nextRoundTimerId = null;

    if (animationId) {
        cancelAnimationFrame(animationId);
        animationId = null;
    }

    gameRunning = false;
    lineMoving = false;
    lastAnimationTimestamp = null;
    drillComplete = false;
    roundLocked = false;
    pressedCorrectButton = false;
    pressedOnBeat = false;
    lastControllerButtons = [];
    lastPsHomePressed = false;

    lineSpeed = parseFloat(speedSelect.value);
    drillLength = drillLengthSelect.value;

    score = 0;
    attempts = 0;
    updateScoreboard();

    // Every new drill starts at 1200 ms.
    tempoMs = STARTING_TEMPO_MS;
    updateTempoDisplay();

    fetch("/api/qb-practice-start", {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            mode: modeSelect.value,
            speed: speedSelect.value,
            drillLength: drillLengthSelect.value
        })
    }).catch(error => {
        console.log("Practice tracking failed:", error);
    });

    gameArea.classList.remove("hidden");
    startBtn.disabled = true;
    startBtn.textContent = "Starting...";
    feedback.textContent = "Starting in 3...";

    setTimeout(() => {
        if (thisStartSequence !== startSequenceId) return;
        feedback.textContent = "Starting in 2...";
    }, 1000);

    setTimeout(() => {
        if (thisStartSequence !== startSequenceId) return;
        feedback.textContent = "Starting in 1...";
    }, 2000);

    setTimeout(() => {
        if (thisStartSequence !== startSequenceId) return;

        gameRunning = true;
        startBtn.disabled = false;
        startBtn.textContent = "Restart Practice";

        nextRound();
        startTempo();
        gameLoop();
    }, 3000);
}

function getButtonSet() {
    const mode = modeSelect.value;

    if (mode.includes("xbox")) {
        return xboxButtons;
    }

    return ps5Buttons;
}

function nextRound() {
    if (!gameRunning || drillComplete) return;

    // A delayed next round may become due while paused. Keep waiting
    // rather than changing the target underneath the pause screen.
    if (practicePaused) {
        clearTimeout(nextRoundTimerId);
        nextRoundTimerId = setTimeout(nextRound, 100);
        return;
    }

    nextRoundTimerId = null;

    const buttons = getButtonSet();
    currentTarget = buttons[Math.floor(Math.random() * buttons.length)];
    currentPassType = choosePassType();
    updatePassTypeCue();

    targetButton.textContent = currentTarget.label;
    targetButton.className = "target-button " + currentTarget.className;

    feedback.textContent = `${currentPassType.label}: ${currentPassType.cue} ${currentTarget.label} on the knock`;

    linePosition = 0;
    movingLine.style.left = "0%";
    pressedCorrectButton = false;
    pressedOnBeat = false;
    lineMoving = false;
    roundLocked = false;
}

function gameLoop(timestamp) {
    if (!gameRunning) return;

    const now = Number.isFinite(timestamp) ? timestamp : performance.now();

    // Keep the animation loop alive, but freeze the moving line,
    // controller input, releases, scoring, and target changes.
    if (practicePaused) {
        // Keep the timing reference current so resuming cannot create
        // one large catch-up frame.
        lastAnimationTimestamp = now;
        animationId = requestAnimationFrame(gameLoop);
        return;
    }

    const deltaMs = lastAnimationTimestamp === null
        ? 0
        : Math.min(50, Math.max(0, now - lastAnimationTimestamp));
    lastAnimationTimestamp = now;

    if (lineMoving) {
        // lineSpeed was originally tuned as percent-per-frame at ~60 Hz.
        // Scale by elapsed time so 90/120 Hz phones run at the same speed.
        const sixtyHzFrameMs = 1000 / 60;
        const frameScale = deltaMs / sixtyHzFrameMs;
        linePosition += lineSpeed * frameScale;

        if (linePosition > 100 && !roundLocked) {
            roundLocked = true;
            lineMoving = false;
            attempts++;
            feedback.textContent = "Too late!";
            updateScoreboard();

            if (isDrillFinished()) {
                finishDrill();
            } else {
                scheduleNextRound(700);
            }

            linePosition = 0;
        }

        movingLine.style.left = linePosition + "%";
    }

    checkControllerInput();
    animationId = requestAnimationFrame(gameLoop);
}

function checkRelease() {
    if (practicePaused || drillComplete || roundLocked) return;

    roundLocked = true;
    lineMoving = false;
    attempts++;

    // Releasing inside the green region is a successful pass and plays the ding.
    // Knock rhythm remains a separate practice cue. Tempo never changes automatically.
    const { min, max, label } = currentPassType;
    if (linePosition >= min && linePosition <= max) {
        score++;
        feedback.textContent = `Perfect ${label} pass!`;

        perfectSound.currentTime = 0;
        perfectSound.play().catch(error => {
            console.log("Perfect sound failed:", error);
        });
    } else if (linePosition < min) {
        feedback.textContent = linePosition >= min - 8
            ? `Too early for ${label}!`
            : `Way too early for ${label}!`;
    } else {
        feedback.textContent = linePosition <= max + 8
            ? `Too late for ${label}!`
            : `Held too long for ${label}!`;
    }

    updateScoreboard();

    if (isDrillFinished()) {
        finishDrill();
    } else {
        scheduleNextRound(250);
    }
}

function wrongButton() {
    if (practicePaused || drillComplete || roundLocked) return;

    roundLocked = true;
    lineMoving = false;
    pressedCorrectButton = false;
    attempts++;

    feedback.textContent = "Wrong button!";

    // Wrong buttons no longer slow the tempo automatically.
    wrongSound.currentTime = 0;
    wrongSound.play().catch(error => {
        console.log("Wrong sound failed:", error);
    });

    updateScoreboard();

    if (isDrillFinished()) {
        finishDrill();
    } else {
        scheduleNextRound(350);
    }
}

function scheduleNextRound(delayMs) {
    clearTimeout(nextRoundTimerId);

    const waitForNextRound = () => {
        if (!gameRunning || drillComplete) {
            nextRoundTimerId = null;
            return;
        }

        if (practicePaused) {
            nextRoundTimerId = setTimeout(waitForNextRound, 100);
            return;
        }

        nextRoundTimerId = null;
        nextRound();
    };

    nextRoundTimerId = setTimeout(waitForNextRound, delayMs);
}

function isDrillFinished() {
    if (drillLength === "free") {
        return false;
    }

    return attempts >= parseInt(drillLength, 10);
}

function finishDrill() {
    drillComplete = true;
    gameRunning = false;
    lineMoving = false;
    practicePaused = false;

    stopTempo();
    clearTimeout(nextRoundTimerId);
    nextRoundTimerId = null;

    if (window.WurdPracticeControls?.isPaused()) {
        window.WurdPracticeControls.setPaused(false);
    }

    if (animationId) {
        cancelAnimationFrame(animationId);
        animationId = null;
    }

    const accuracy = attempts === 0 ? 0 : Math.round((score / attempts) * 100);

    feedback.textContent = `Drill Complete! Score: ${score}/${attempts} - Accuracy: ${accuracy}%`;
    startBtn.textContent = "Start New Drill";
}

function updateScoreboard() {
    scoreEl.textContent = score;
    attemptsEl.textContent = attempts;

    const accuracy = attempts === 0 ? 0 : Math.round((score / attempts) * 100);
    accuracyEl.textContent = accuracy + "%";
}

function checkControllerInput() {
    if (practicePaused) return;

    const mode = modeSelect.value;
    if (!mode.startsWith("controller")) return;

    const gamepads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gamepad = gamepads[0];

    if (!gamepad || drillComplete) return;

    handleTempoControllerButtons(gamepad);

    if (!currentTarget) return;

    // Return to the WURD homepage when the browser exposes the
    // DualSense PS/Home button as standard Gamepad button 16.
    const psHomePressed = Boolean(gamepad.buttons[PS_HOME_BUTTON_INDEX]?.pressed);

    if (psHomePressed && !lastPsHomePressed) {
        window.location.assign(WURD_HOME_URL);
        return;
    }

    lastPsHomePressed = psHomePressed;

    const validButtons = getButtonSet().map(button => button.controllerButton);
    const correctButtonIndex = currentTarget.controllerButton;

    for (const buttonIndex of validButtons) {
        const button = gamepad.buttons[buttonIndex];
        if (!button) continue;

        const wasPressed = lastControllerButtons[buttonIndex] || false;
        const isPressed = button.pressed;

        if (isPressed && !wasPressed) {
            if (buttonIndex === correctButtonIndex && !pressedCorrectButton) {
                pressedCorrectButton = true;
                pressedOnBeat = isOnBeat();
                lineMoving = true;

                if (!pressedOnBeat) {
                    feedback.textContent = "Good button, but late on the beat!";
                } else {
                    feedback.textContent = `${currentPassType.label}: release in its target zone!`;
                }
            } else if (buttonIndex !== correctButtonIndex) {
                wrongButton();
            }
        }

        if (
            !isPressed &&
            wasPressed &&
            buttonIndex === correctButtonIndex &&
            pressedCorrectButton
        ) {
            checkRelease();
        }

        lastControllerButtons[buttonIndex] = isPressed;
    }
}

function handleTempoControllerButtons(gamepad) {
    const l2 = gamepad.buttons[L2_BUTTON];
    const r2 = gamepad.buttons[R2_BUTTON];

    if (l2) {
        const wasPressed = lastControllerButtons[L2_BUTTON] || false;
        const isPressed = l2.pressed;

        if (isPressed && !wasPressed) {
            decreaseTempo();
        }

        lastControllerButtons[L2_BUTTON] = isPressed;
    }

    if (r2) {
        const wasPressed = lastControllerButtons[R2_BUTTON] || false;
        const isPressed = r2.pressed;

        if (isPressed && !wasPressed) {
            increaseTempo();
        }

        lastControllerButtons[R2_BUTTON] = isPressed;
    }
}

// L2/LT decreases the tempo by making the interval longer (slower).
function decreaseTempo() {
    if (practicePaused) return;

    const oldTempo = tempoMs;
    tempoMs = Math.min(SLOWEST_TEMPO_MS, tempoMs + TEMPO_STEP_MS);

    if (tempoMs !== oldTempo) {
        restartTempoAfterChange();
    }

    updateTempoDisplay();
}

// R2/RT increases the tempo by making the interval shorter (faster).
function increaseTempo() {
    if (practicePaused) return;

    const oldTempo = tempoMs;
    tempoMs = Math.max(FASTEST_TEMPO_MS, tempoMs - TEMPO_STEP_MS);

    if (tempoMs !== oldTempo) {
        restartTempoAfterChange();
    }

    updateTempoDisplay();
}

function updateTempoDisplay() {
    if (!tempoDisplay) return;

    const mode = modeSelect.value;
    const shoulderLabels = mode.includes("xbox")
        ? "LT slower | RT faster"
        : "L2 slower | R2 faster";

    tempoDisplay.textContent = `Tempo: ${tempoMs}ms | ${shoulderLabels}`;

    // The old tempo button is now display-only.
    if (tempoDisplay.tagName === "BUTTON") {
        tempoDisplay.disabled = true;
    }
}

function startTempo() {
    stopTempo();

    if (!gameRunning || drillComplete || practicePaused) return;

    playKnock();
    tempoTimerId = setTimeout(tempoLoop, tempoMs);
}

function tempoLoop() {
    if (!gameRunning || drillComplete || practicePaused) {
        tempoTimerId = null;
        return;
    }

    playKnock();
    tempoTimerId = setTimeout(tempoLoop, tempoMs);
}

function restartTempoAfterChange() {
    stopTempo();

    if (!gameRunning || drillComplete || practicePaused) return;

    // Do not make an extra instant knock when the tempo changes.
    // Schedule the next knock using the new interval.
    tempoTimerId = setTimeout(tempoLoop, tempoMs);
}

function stopTempo() {
    if (tempoTimerId) {
        clearTimeout(tempoTimerId);
        tempoTimerId = null;
    }
}

function playKnock() {
    lastKnockTime = performance.now();

    knockSound.currentTime = 0;
    knockSound.play().catch(error => {
        console.log("Knock sound failed:", error);
    });
}

function isOnBeat() {
    const now = performance.now();
    const timeSinceLastKnock = now - lastKnockTime;
    const timeUntilNextKnock = tempoMs - timeSinceLastKnock;

    const nearestBeatDistance = Math.min(
        Math.abs(timeSinceLastKnock),
        Math.abs(timeUntilNextKnock)
    );

    return nearestBeatDistance <= beatWindowMs;
}

window.addEventListener("gamepadconnected", function(event) {
    feedback.textContent = "Controller connected: " + event.gamepad.id;
    updateTempoDisplay();
});

window.addEventListener("gamepaddisconnected", function() {
    feedback.textContent = "Controller disconnected.";
});

modeSelect.addEventListener("change", updateTempoDisplay);
updateTempoDisplay();

window.addEventListener("wurd:practice-stop", () => {
    ++startSequenceId; gameRunning=false; drillComplete=true; practicePaused=false; lineMoving=false; roundLocked=true;
    stopTempo(); clearTimeout(nextRoundTimerId); nextRoundTimerId=null;
    if(animationId !== null) cancelAnimationFrame(animationId); animationId=null;
    pressedCorrectButton=false; startBtn.disabled=false; startBtn.textContent="Start Practice";
    gameArea.classList.add("hidden");
});

// Load shared controls if the template has not already included them.
if (!window.WurdPracticeControls && !document.querySelector('script[src*="practice_controls.js"]')) {
    const shared = document.createElement("script"); shared.src = "/static/practice_controls.js"; document.head.appendChild(shared);
}
