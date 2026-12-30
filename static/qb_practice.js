// WURD QB Passing Practice v5.0 — Moving Receiver Reaction + classic timing
// VERSION 4: Universal D-pad stop/settings.
// WURD QB Passing Practice v3 — randomized bullet / touch / lob passes
// Mobile refresh-rate fix: moving meter now uses elapsed time instead of movement-per-frame.
// Modified section: animation/gameLoop timing (originally around lines 304-337).

const drillTypeSelect = document.getElementById("drillTypeSelect");
let isMovingDrill = false;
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

    if (isMovingDrill) {
        if (practicePaused) resetMovingHold();
        syncMovingInput();
        if (!practicePaused) feedback.textContent = "Watch for green.";
        return;
    }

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
    if (isMovingDrill || !mode.startsWith("keyboard")) return;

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
    if (isMovingDrill || !mode.startsWith("keyboard")) return;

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

    stopMovingDrill();
    isMovingDrill = drillTypeSelect.value === "moving";
    updateDrillLayout(isMovingDrill);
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
            drillLength: drillLengthSelect.value,
            drillType: drillTypeSelect.value
        })
    }).catch(error => {
        console.log("Practice tracking failed:", error);
    });

    gameArea.classList.remove("hidden");
    if (isMovingDrill) prepareMovingDrill();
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

        if (isMovingDrill) {
            syncMovingInput();
            feedback.textContent = "Watch for green.";
        } else {
            nextRound();
            startTempo();
        }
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
        if (isMovingDrill) syncMovingInput();
        animationId = requestAnimationFrame(gameLoop);
        return;
    }

    const deltaMs = lastAnimationTimestamp === null
        ? 0
        : Math.min(50, Math.max(0, now - lastAnimationTimestamp));
    lastAnimationTimestamp = now;

    if (isMovingDrill) {
        movingLoop(deltaMs);
        if (gameRunning) animationId = requestAnimationFrame(gameLoop);
        return;
    }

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
    if (isMovingDrill) closeMovingReceiver();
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
    if (isMovingDrill && movingState?.reactionCount) feedback.textContent += ` · Avg. reaction: ${Math.round(movingState.reactionSum / movingState.reactionCount)} ms`;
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
    if (drillTypeSelect.value === "moving") {
        const xbox = modeSelect.value.includes("xbox");
        tempoDisplay.textContent = `Receiver speed: ${movingLevel().name} · ${xbox ? "LT slower | RT faster" : "L2 slower | R2 faster"}`;
        return;
    }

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

function stopPractice() {
    ++startSequenceId; gameRunning=false; drillComplete=true; practicePaused=false; lineMoving=false; roundLocked=true;
    stopTempo(); clearTimeout(nextRoundTimerId); nextRoundTimerId=null;
    if(animationId !== null) cancelAnimationFrame(animationId); animationId=null;
    pressedCorrectButton=false; startBtn.disabled=false; startBtn.textContent="Start Practice";
    stopMovingDrill();
    if (window.WurdPracticeControls?.isPaused()) window.WurdPracticeControls.setPaused(false);
    gameArea.classList.add("hidden");
}
window.addEventListener("wurd:practice-stop", stopPractice);

// Load shared controls if the template has not already included them.
if (!window.WurdPracticeControls && !document.querySelector('script[src*="practice_controls.js"]')) {
    const shared = document.createElement("script"); shared.src = "/static/practice_controls.js"; document.head.appendChild(shared);
}

// v5.0: Moving receiver drill. Independent state machine; classic timing is unchanged.
const movingField = document.getElementById("movingField");
const movingDifficulty = document.getElementById("movingDifficulty");
const movingDifficultyLabel = document.getElementById("movingDifficultyLabel");
const movingHelp = document.getElementById("movingHelp");
const reactionStat = document.getElementById("reactionStat");
const missedStat = document.getElementById("missedStat");
const reactionTimeEl = document.getElementById("reactionTime");
const missedOpeningsEl = document.getElementById("missedOpenings");

const MOVING_LEVELS = [
    { name: "Slow", speed: 95, window: 1500 },
    { name: "Normal", speed: 145, window: 1050 },
    { name: "Fast", speed: 195, window: 750 },
    { name: "Very Fast", speed: 255, window: 550 }
];
const MOVING_GAP_MIN_MS = 550;
const MOVING_GAP_MAX_MS = 1450;
const MOVING_RECOVERY_MS = 180;
let movingState = null;

function movingLevel() {
    return MOVING_LEVELS[Number(movingDifficulty.value)] || MOVING_LEVELS[1];
}

function updateDrillLayout(activeMoving = drillTypeSelect.value === "moving") {
    movingDifficulty.classList.toggle("hidden", !activeMoving);
    movingDifficultyLabel.classList.toggle("hidden", !activeMoving);
    movingHelp.classList.toggle("hidden", !activeMoving);
    gameArea.classList.toggle("moving-mode", activeMoving);
    movingField.classList.toggle("hidden", !activeMoving);
    targetButton.classList.toggle("hidden", activeMoving);
    passTypeDisplay.classList.toggle("hidden", activeMoving);
    meterTrack.classList.toggle("hidden", activeMoving);
    reactionStat.classList.toggle("hidden", !activeMoving);
    missedStat.classList.toggle("hidden", !activeMoving);
    updateTempoDisplay();
}

function movingRandom(min, max) {
    return min + Math.random() * (max - min);
}

function prepareMovingDrill() {
    movingField.replaceChildren();
    movingState = {
        clock: 0, phase: "gap", until: movingRandom(700, 1200),
        acceptAfter: 0, active: null, pressAt: 0, openAt: 0,
        pendingReaction: null, reactionSum: 0, reactionCount: 0,
        missed: 0, previous: null, padId: null, padIndex: null,
        receivers: [], buttons: getButtonSet().slice()
    };
    // Spread the receivers at the start; after that they never reset between throws.
    const starts = [[.10,.15],[.72,.12],[.42,.48],[.14,.77],[.80,.75]];
    movingState.buttons.forEach((button, i) => {
        const element = document.createElement("div");
        element.className = "moving-receiver";
        const symbol = document.createElement("span");
        symbol.className = "receiver-symbol";
        symbol.textContent = button.label;
        const cue = document.createElement("span");
        cue.className = "receiver-cue";
        const meter = document.createElement("div");
        meter.className = "receiver-meter";
        const zone = document.createElement("div");
        zone.className = "receiver-zone";
        const line = document.createElement("div");
        line.className = "receiver-line";
        meter.append(zone, line);
        element.append(symbol, cue, meter);
        movingField.append(element);
        const angle = Math.PI * 2 * i / 5 + movingRandom(.2, .7);
        const receiver = {
            button, element, cue, zone, line,
            x: starts[i][0] * Math.max(0, movingField.clientWidth - element.offsetWidth),
            y: starts[i][1] * Math.max(0, movingField.clientHeight - element.offsetHeight),
            vx: Math.cos(angle), vy: Math.sin(angle), rate: movingRandom(.8, 1.2)
        };
        movingState.receivers.push(receiver);
        renderReceiver(receiver);
    });
    reactionTimeEl.textContent = "—";
    missedOpeningsEl.textContent = "0";
}

function renderReceiver(r) {
    r.element.style.transform = `translate3d(${r.x.toFixed(1)}px, ${r.y.toFixed(1)}px, 0)`;
}

function moveReceivers(deltaMs) {
    const fieldWidth = movingField.clientWidth;
    const fieldHeight = movingField.clientHeight;
    const dt = deltaMs / 1000;
    const speed = movingLevel().speed;
    for (const r of movingState.receivers) {
        const maxX = Math.max(0, fieldWidth - r.element.offsetWidth);
        const maxY = Math.max(0, fieldHeight - r.element.offsetHeight);
        r.x += r.vx * speed * r.rate * dt;
        r.y += r.vy * speed * r.rate * dt;
        if (r.x <= 0) { r.x = 0; r.vx = Math.abs(r.vx); }
        else if (r.x >= maxX) { r.x = maxX; r.vx = -Math.abs(r.vx); }
        if (r.y <= 0) { r.y = 0; r.vy = Math.abs(r.vy); }
        else if (r.y >= maxY) { r.y = maxY; r.vy = -Math.abs(r.vy); }
        renderReceiver(r);
    }
}

function closeMovingReceiver() {
    const r = movingState?.active;
    if (!r) return;
    r.element.classList.remove("is-open", "is-holding");
    r.cue.textContent = "";
    r.line.style.left = "0%";
    movingState.active = null;
}

function openMovingReceiver() {
    const s = movingState;
    const receiver = s.receivers[Math.floor(Math.random() * s.receivers.length)];
    s.active = receiver;
    s.pass = choosePassType(); // Same 65% bullet / 25% touch / 10% lob as classic.
    s.phase = "open";
    s.openAt = s.clock;
    s.until = s.clock + movingLevel().window;
    s.pendingReaction = null;
    receiver.element.classList.add("is-open");
    receiver.cue.textContent = s.pass.label;
    receiver.zone.style.left = s.pass.min + "%";
    receiver.zone.style.width = (s.pass.max - s.pass.min) + "%";
    receiver.line.style.left = "0%";
    feedback.textContent = "Find the open receiver!";
}

function finishMovingAttempt(success, message, missed = false) {
    const s = movingState;
    if (!gameRunning || drillComplete || !s) return;
    if (s.pendingReaction !== null) {
        s.reactionSum += s.pendingReaction;
        s.reactionCount++;
        reactionTimeEl.textContent = Math.round(s.reactionSum / s.reactionCount) + " ms";
    }
    if (missed) missedOpeningsEl.textContent = ++s.missed;
    s.pendingReaction = null;
    attempts++;
    if (success) score++;
    updateScoreboard();
    feedback.textContent = message;
    const sound = success ? perfectSound : wrongSound;
    sound.currentTime = 0;
    sound.play().catch(() => {});
    closeMovingReceiver();
    s.phase = "gap";
    s.acceptAfter = s.clock + MOVING_RECOVERY_MS;
    s.until = s.clock + movingRandom(MOVING_GAP_MIN_MS, MOVING_GAP_MAX_MS);
    if (isDrillFinished()) finishDrill();
}

function movingPress(buttonIndex) {
    const s = movingState;
    if (s.phase === "gap" && s.clock < s.acceptAfter) return;
    if (s.phase === "open" && s.active.button.controllerButton === buttonIndex) {
        s.phase = "holding";
        s.pressAt = s.clock;
        s.pendingReaction = s.clock - s.openAt;
        s.active.element.classList.add("is-holding");
        feedback.textContent = "Release for the " + s.pass.label.toLowerCase() + " pass.";
    } else if (s.phase === "gap") {
        finishMovingAttempt(false, "Forced pass — no receiver was open!");
    } else if (s.phase === "open") {
        finishMovingAttempt(false, "Wrong receiver — look for green!");
    } else if (s.phase === "holding" && s.active.button.controllerButton !== buttonIndex) {
        finishMovingAttempt(false, "Wrong receiver button during the throw!");
    }
}

function movingHoldPosition() {
    // Same duration calibration as the original release meter, independent of receiver speed.
    return (movingState.clock - movingState.pressAt) * lineSpeed / (1000 / 60);
}

function movingRelease(buttonIndex) {
    const s = movingState;
    if (s.phase !== "holding" || s.active.button.controllerButton !== buttonIndex) return;
    const pos = movingHoldPosition();
    const pass = s.pass;
    const reaction = Math.round(s.pendingReaction);
    if (pos >= pass.min && pos <= pass.max) {
        finishMovingAttempt(true, `Perfect ${pass.label} pass! Reaction: ${reaction} ms`);
    } else {
        finishMovingAttempt(false, pos < pass.min
            ? `Released too early for ${pass.label}.`
            : `Held too long for ${pass.label}.`);
    }
}

function movingPad() {
    return Array.from(navigator.getGamepads?.() || []).find(pad => pad && pad.connected !== false);
}

function movingButtonSnapshot(pad) {
    return Array.from(pad.buttons, button => Boolean(button?.pressed));
}

function resetMovingHold() {
    // Pausing/disconnecting during a throw cancels the half-completed input,
    // not an attempt. The same receiver reopens on resume.
    const s = movingState;
    if (s?.phase !== "holding") return;
    s.phase = "open";
    s.pendingReaction = null;
    s.openAt = s.clock;
    s.until = s.clock + movingLevel().window;
    s.active.element.classList.remove("is-holding");
    s.active.line.style.left = "0%";
}

function syncMovingInput() {
    if (!movingState) return;
    const pad = movingPad();
    movingState.previous = pad ? movingButtonSnapshot(pad) : null;
    movingState.padId = pad?.id ?? null;
    movingState.padIndex = pad?.index ?? null;
}

function changeMovingDifficulty(step) {
    movingDifficulty.value = String(Math.max(0, Math.min(3, Number(movingDifficulty.value) + step)));
    updateTempoDisplay();
}

function movingLoop(deltaMs) {
    const s = movingState;
    const pad = movingPad();
    if (!pad) {
        resetMovingHold();
        s.previous = null;
        feedback.textContent = "Connect your controller and press any button to continue.";
        return; // No controller? Freeze motion, reaction windows and scoring.
    }
    const current = movingButtonSnapshot(pad);
    if (!s.previous || s.padId !== pad.id || s.padIndex !== pad.index) {
        resetMovingHold();
        s.previous = current;
        s.padId = pad.id;
        s.padIndex = pad.index;
        feedback.textContent = "Watch for green.";
        return; // A button held while connecting never counts as an intentional throw.
    }
    const previous = s.previous;
    s.previous = current;
    const rising = index => current[index] && !previous[index];
    if (rising(PS_HOME_BUTTON_INDEX)) {
        window.location.assign(WURD_HOME_URL);
        return;
    }
    if (rising(L2_BUTTON)) changeMovingDifficulty(-1);
    if (rising(R2_BUTTON)) changeMovingDifficulty(1);
    s.clock += deltaMs;
    moveReceivers(deltaMs);

    // Score expired openings, then wait for a new one. The other receivers keep moving.
    if (s.phase === "open" && s.clock >= s.until) {
        finishMovingAttempt(false, "Missed opening — receiver is covered again.", true);
        return;
    }
    // Ignore simultaneous subsequent presses after a result has already been recorded.
    const before = attempts;
    // Check releases before presses, preserving the actual hold duration.
    for (const b of s.buttons) {
        const index = b.controllerButton;
        if (!current[index] && previous[index]) movingRelease(index);
        if (!gameRunning || attempts !== before) return;
    }
    for (const b of s.buttons) {
        const index = b.controllerButton;
        if (rising(index)) movingPress(index);
        if (!gameRunning || attempts !== before) return;
    }
    // A receiver cannot be chosen before the frame displaying the green cue.
    if (s.phase === "gap" && s.clock >= s.until) openMovingReceiver();
    if (s.phase === "holding") {
        const pos = movingHoldPosition();
        s.active.line.style.left = Math.min(100, pos) + "%";
        if (pos > 100) finishMovingAttempt(false, `Held too long for ${s.pass.label}.`);
    }
}

function stopMovingDrill() {
    closeMovingReceiver();
    movingState = null;
}

drillTypeSelect.addEventListener("change", () => {
    if (gameRunning || startBtn.disabled || !gameArea.classList.contains("hidden")) stopPractice();
    updateDrillLayout();
});
movingDifficulty.addEventListener("change", updateTempoDisplay);
modeSelect.addEventListener("change", () => {
    if (isMovingDrill && (gameRunning || startBtn.disabled)) stopPractice();
});
updateDrillLayout();
