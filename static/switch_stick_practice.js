// VERSION 15: Hold/release Triangle, Square (swat), and X (tackle).
// VERSION 14: Pass Switch Reaction hold Triangle while moving; release to finish.
// VERSION 13: Pass Switch Reaction recovery, arrival timing, live receiver tracking and quieter buzzer.
// VERSION 12: Seven-second Full-Field pre-snap alignment (Circle + left stick).
// VERSION 10: Universal D-pad stop/settings.
// VERSION 9: Looser coverage, projected catch switching and hold/release interception timing.
// VERSION 8: Full-field coverage drill with five routes, repeat switching and airborne ball.
// VERSION 7: Live defender movement throughout routes; live-position Switch Stick targeting.
"use strict";

// VERSION 6: Pass Switch Reaction finish choices — △ play ball, □ swat, ✕ safe tackle, RS↑ Hit Stick

// WURD Switch Stick Practice - Pass Switch Reaction update 2026-10-03

let fullPlay = null;
const fullMode = () => drillType === "full_field";
const modeSelect = document.getElementById("modeSelect");
const drillTypeSelect = document.getElementById("drillTypeSelect");
const routeSpeedSelect = document.getElementById("routeSpeedSelect");
const reactionWindowSelect = document.getElementById("reactionWindowSelect");
const drillLengthSelect = document.getElementById("drillLengthSelect");
const startBtn = document.getElementById("startBtn");
const gameArea = document.getElementById("gameArea");
const defenderLayer = document.getElementById("defenderLayer");
const receiverLayer = document.getElementById("receiverLayer");
const practiceInstructions = document.getElementById("practiceInstructions");
const feedback = document.getElementById("feedback");
const controllerStatus = document.getElementById("controllerStatus");
const stickStatus = document.getElementById("stickStatus");
const leftStickStatus = document.getElementById("leftStickStatus");
const stickDot = document.getElementById("stickDot");
const leftStickDot = document.getElementById("leftStickDot");
const leftStickPanel = document.getElementById("leftStickPanel");
const flickDetails = document.getElementById("flickDetails");
const movementDetails = document.getElementById("movementDetails");
const coverHud = document.getElementById("coverHud");
const coverPhaseLabel = document.getElementById("coverPhaseLabel");
const passTime = document.getElementById("passTime");
const passMeterFill = document.getElementById("passMeterFill");
const flickArrow = document.getElementById("flickArrow");
const routeTrail = document.getElementById("routeTrail");

const scoreEl = document.getElementById("score");
const scoreLabel = document.getElementById("scoreLabel");
const switchScoreItem = document.getElementById("switchScoreItem");
const switchCorrectEl = document.getElementById("switchCorrect");
const attemptsEl = document.getElementById("attempts");
const accuracyEl = document.getElementById("accuracy");
const accuracyLabel = document.getElementById("accuracyLabel");
const averageReactionEl = document.getElementById("averageReaction");
const streakEl = document.getElementById("streak");
const bestStreakEl = document.getElementById("bestStreak");

const perfectSound = new Audio("/static/sounds/perfect.mp3");
perfectSound.volume = 0.6;

const wrongSound = new Audio("/static/sounds/wrong.mp3");
wrongSound.volume = 0.12;

// Standard browser Gamepad mapping for DualSense and Xbox controllers.
const LEFT_STICK_X_AXIS = 0;
const LEFT_STICK_Y_AXIS = 1;
const RIGHT_STICK_X_AXIS = 2;
const RIGHT_STICK_Y_AXIS = 3;
const NEUTRAL_THRESHOLD = 0.30;
const FLICK_THRESHOLD = 0.72;
const MIN_DIRECTION_MAGNITUDE = 0.35;
const LEFT_STICK_DEADZONE = 0.14;
const DEFENDER_MOVE_SPEED = 18.5;
const FULL_PRE_SNAP_MS = 7000;
const COVERAGE_RADIUS = 5.5;
const PASS_REACTION_FINISH_GRACE_MS = 560;

const ROUND_FEEDBACK_MS = 1100;
const NEXT_TARGET_DELAY_MS = 260;
const ROUTE_BREAK_FRACTION = 0.52;

const PS_HOME_BUTTON_INDEX = 16;
const PS_X_BUTTON_INDEX = 0;
const PS_CIRCLE_BUTTON_INDEX = 1;
const PS_SQUARE_BUTTON_INDEX = 2;
const PS_TRIANGLE_BUTTON_INDEX = 3;
const WURD_HOME_URL = "/";

const defenders = [
    { id: "FS", role: "FS", x: 50, y: 16 },
    { id: "SS", role: "SS", x: 72, y: 27 },
    { id: "LCB", role: "LCB", x: 14, y: 31 },
    { id: "RCB", role: "RCB", x: 86, y: 31 },
    { id: "NICKEL", role: "NICKEL", x: 28, y: 49 },
    { id: "MLB", role: "MLB", x: 50, y: 61 },
    { id: "OLB", role: "OLB", x: 72, y: 49 },
];

let defenderPositions = {};
const pressedMovementKeys = new Set();

let gameRunning = false;
let drillComplete = false;
let roundLocked = true;
let waitingForNeutral = true;
let practicePaused = false;
let pauseStartedAt = 0;
let animationId = null;
let roundTimeoutId = null;
let nextRoundTimerId = null;
let countdownTimerIds = [];
let startSequenceId = 0;
let lastPsHomePressed = false;
let lastXPressed = false;
let lastCirclePressed = false;
let lastSquarePressed = false;
let lastTrianglePressed = false;
let passReactionArmed = null;
let lastHitStickUp = false;
let passReactionPhase = "idle";
let passReactionNeedsSwitch = false;
let passReactionBestDefenderId = null;
let passReactionThrowAt = 0;
let passReactionSwitchedAt = 0;
let passReactionFirstMoveChecked = false;
let passReactionSwitchWasCorrect = null;
let passReactionMoveWasCorrect = null;

const pauseAwareTimers = {
    round: null,
    next: null,
};

let activeGamepadIndex = null;
let currentControlledId = "MLB";
let targetDefenderId = null;
let selectedDefenderId = null;
let lastTargetDefenderId = null;
let roundStartedAt = 0;
let reactionWindowMs = 0;
let routeSpeedMs = 1050;
let drillLength = "free";
let drillType = "route_reaction";

let activeRoute = null;
let receiverElement = null;
let catchPointElement = null;
let coverPhaseActive = false;
let coverResolved = false;
let pendingCoverAttempt = null;
let leftStickVector = { x: 0, y: 0 };
let lastAnimationTimestamp = null;

let score = 0;
let attempts = 0;
let streak = 0;
let bestStreak = 0;
let totalReactionMs = 0;
let measuredReactionCount = 0;
let switchCorrectCount = 0;

startBtn.addEventListener("click", startGame);
modeSelect.addEventListener("change", updateModeHelp);
drillTypeSelect.addEventListener("change", updateDrillTypeHelp);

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
        pauseStartedAt = 0;

        // Do not leave the universal overlay open during the countdown
        // or after the drill has finished.
        if (window.WurdPracticeControls?.isPaused()) {
            window.WurdPracticeControls.setPaused(false);
        }
        return;
    }

    const shouldPause = Boolean(event.detail?.paused);

    if (shouldPause === practicePaused) {
        return;
    }

    if (shouldPause) {
        practicePaused = true;
        passReactionArmed = null;
        if (fullPlay) { fullPlay.triangleHeld=false; fullPlay.meter.classList.add("hidden"); }
        pauseStartedAt = performance.now();
        pauseActiveTimers();

        // Prevent movement or a held right stick from being processed
        // immediately when the practice resumes.
        pressedMovementKeys.clear();
        leftStickVector = { x: 0, y: 0 };
        updateLeftStickMonitor(0, 0);
        waitingForNeutral = true;
        return;
    }

    const pausedFor = Number(event.detail?.pausedFor) ||
        Math.max(0, performance.now() - pauseStartedAt);

    practicePaused = false;
    pauseStartedAt = 0;

    // Route animation, pass arrival, and reaction measurements all use
    // absolute timestamps. Move them forward by the paused duration.
    if (fullPlay && pausedFor > 0) fullPlay.start += pausedFor;
    if (activeRoute && pausedFor > 0) {
        activeRoute.startedAt += pausedFor;

        if (Number.isFinite(activeRoute.passArrivalAt)) {
            activeRoute.passArrivalAt += pausedFor;
        }
    }

    if (roundStartedAt && pausedFor > 0) {
        roundStartedAt += pausedFor;
    }

    lastAnimationTimestamp = null;
    waitingForNeutral = true;
    resumeActiveTimers();
});

window.addEventListener("gamepadconnected", function(event) {
    activeGamepadIndex = event.gamepad.index;
    showControllerConnected(event.gamepad);
});

window.addEventListener("gamepaddisconnected", function(event) {
    if (activeGamepadIndex === event.gamepad.index) {
        activeGamepadIndex = null;
    }

    controllerStatus.textContent = "Controller disconnected.";
    controllerStatus.classList.remove("connected");
});

document.addEventListener("keydown", function(event) {
    if (
        !gameRunning ||
        drillComplete ||
        practicePaused ||
        modeSelect.value !== "keyboard"
    ) {
        return;
    }

    if (isMovementKey(event.key)) {
        event.preventDefault();
        pressedMovementKeys.add(event.key.toLowerCase());
        const movementVector = getKeyboardMovementVector();
        leftStickVector = movementVector;
        updateLeftStickMonitor(movementVector.x, movementVector.y);
        return;
    }

    if (event.repeat) return;

    if (fullMode() && event.key.toLowerCase() === "t") { event.preventDefault(); fullTriangle(true); return; }
    if (fullMode() && event.key.toLowerCase() === "o") { event.preventDefault(); fullCircle(); return; }
    if (drillType === "pass_switch_reaction") {
        const key = event.key.toLowerCase();
        if (key === "o") { event.preventDefault(); handlePassReactionCircle(); return; }
        if (key === "t" || key === "4") { event.preventDefault(); handlePassReactionButton("play_ball", true); return; }
        if (key === "3") { event.preventDefault(); handlePassReactionButton("swat", true); return; }
        if (key === "1") { event.preventDefault(); handlePassReactionButton("safe", true); return; }
        if (key === "h") { event.preventDefault(); handlePassReactionFinish("hit_stick"); return; }
    }

    const vector = keyboardVectorForKey(event.key);
    if (!vector) return;

    event.preventDefault();
    updateStickMonitor(vector.x, vector.y);

    if (!roundLocked) {
        processFlick(vector.x, vector.y);
    }
});

document.addEventListener("keyup", function(event) {
    if (fullMode() && event.key.toLowerCase() === "t") { fullTriangle(false); return; }
    if (practicePaused || modeSelect.value !== "keyboard") return;
    if (drillType === "pass_switch_reaction") {
        const action = {t:"play_ball", "4":"play_ball", "3":"swat", "1":"safe"}[event.key.toLowerCase()];
        if (action) { handlePassReactionButton(action, false); return; }
    }

    if (isMovementKey(event.key)) {
        pressedMovementKeys.delete(event.key.toLowerCase());
        const movementVector = getKeyboardMovementVector();
        leftStickVector = movementVector;
        updateLeftStickMonitor(movementVector.x, movementVector.y);
        return;
    }

    if (!keyboardVectorForKey(event.key)) return;

    updateStickMonitor(0, 0);
    waitingForNeutral = false;
});

function clearPauseAwareTimer(name) {
    const timer = pauseAwareTimers[name];

    if (timer?.id !== null && timer?.id !== undefined) {
        clearTimeout(timer.id);
    }

    pauseAwareTimers[name] = null;

    if (name === "round") {
        roundTimeoutId = null;
    } else if (name === "next") {
        nextRoundTimerId = null;
    }
}

function armPauseAwareTimer(name) {
    const timer = pauseAwareTimers[name];

    if (!timer || practicePaused || !gameRunning || drillComplete) {
        return;
    }

    timer.startedAt = performance.now();

    timer.id = setTimeout(() => {
        pauseAwareTimers[name] = null;

        if (name === "round") {
            roundTimeoutId = null;
        } else if (name === "next") {
            nextRoundTimerId = null;
        }

        if (!gameRunning || drillComplete || practicePaused) {
            return;
        }

        timer.callback();
    }, Math.max(0, timer.remaining));

    if (name === "round") {
        roundTimeoutId = timer.id;
    } else if (name === "next") {
        nextRoundTimerId = timer.id;
    }
}

function setPauseAwareTimer(name, callback, delayMs) {
    clearPauseAwareTimer(name);

    pauseAwareTimers[name] = {
        id: null,
        callback,
        remaining: Math.max(0, Number(delayMs) || 0),
        startedAt: performance.now(),
    };

    armPauseAwareTimer(name);
}

function pauseActiveTimers() {
    const now = performance.now();

    for (const [name, timer] of Object.entries(pauseAwareTimers)) {
        if (!timer || timer.id === null) continue;

        clearTimeout(timer.id);
        timer.id = null;
        timer.remaining = Math.max(
            0,
            timer.remaining - (now - timer.startedAt)
        );

        if (name === "round") {
            roundTimeoutId = null;
        } else if (name === "next") {
            nextRoundTimerId = null;
        }
    }
}

function resumeActiveTimers() {
    armPauseAwareTimer("round");
    armPauseAwareTimer("next");
}

function startGame() {
    const thisStartSequence = ++startSequenceId;

    practicePaused = false;
    pauseStartedAt = 0;

    if (window.WurdPracticeControls?.isPaused()) {
        window.WurdPracticeControls.setPaused(false);
    }

    clearAllTimers();
    stopAnimationLoop();
    clearRouteVisuals();

    gameRunning = false;
    drillComplete = false;
    roundLocked = true;
    waitingForNeutral = true;
    coverPhaseActive = false;
    coverResolved = false;
    pendingCoverAttempt = null;
    leftStickVector = { x: 0, y: 0 };
    lastAnimationTimestamp = null;
    lastPsHomePressed = false;
    lastXPressed = false;
    lastCirclePressed = false;
    lastSquarePressed = false;
    lastTrianglePressed = false;
    lastHitStickUp = false;
    resetPassReactionState();
    pressedMovementKeys.clear();

    drillType = drillTypeSelect.value;
    routeSpeedMs = parseInt(routeSpeedSelect.value, 10) || 1050;
    reactionWindowMs = parseInt(reactionWindowSelect.value, 10) || 0;
    drillLength = drillLengthSelect.value;

    score = 0;
    attempts = 0;
    streak = 0;
    bestStreak = 0;
    totalReactionMs = 0;
    measuredReactionCount = 0;
    switchCorrectCount = 0;

    currentControlledId = "MLB";
    targetDefenderId = null;
    selectedDefenderId = null;
    lastTargetDefenderId = null;
    activeRoute = null;
    resetDefenderPositions();

    updateScoreboard();
    hideFlickArrow();
    renderDefenders();
    updateStickMonitor(0, 0);
    updateLeftStickMonitor(0, 0);
    hideCoverHud();

    gameArea.classList.remove("hidden");
    // Full-field starts directly in its interactive seven-second alignment phase.
    if (fullMode()) {
        gameRunning = true;
        startBtn.disabled = false;
        startBtn.textContent = "Restart Practice";
        logPracticeStart();
        startAnimationLoop();
        beginNextRound();
        return;
    }
    startBtn.disabled = true;
    startBtn.textContent = "Starting...";
    setFeedback("Starting in 3...", "info");

    logPracticeStart();

    countdownTimerIds.push(setTimeout(() => {
        if (thisStartSequence !== startSequenceId) return;
        setFeedback("Starting in 2...", "info");
    }, 1000));

    countdownTimerIds.push(setTimeout(() => {
        if (thisStartSequence !== startSequenceId) return;
        setFeedback("Starting in 1...", "info");
    }, 2000));

    countdownTimerIds.push(setTimeout(() => {
        if (thisStartSequence !== startSequenceId) return;

        gameRunning = true;
        startBtn.disabled = false;
        startBtn.textContent = "Restart Practice";
        startAnimationLoop();
        beginNextRound();
    }, 3000));
}

function beginNextRound() {
    if (!gameRunning || drillComplete || practicePaused) return;

    clearRoundTimer();
    clearRouteVisuals();
    hideFlickArrow();

    selectedDefenderId = null;
    targetDefenderId = null;
    activeRoute = null;
    roundLocked = true;
    waitingForNeutral = true;
    coverPhaseActive = false;
    coverResolved = false;
    pendingCoverAttempt = null;
    leftStickVector = { x: 0, y: 0 };
    resetDefenderPositions();
    updateLeftStickMonitor(0, 0);
    hideCoverHud();

    if (fullMode()) { beginFullPlay(); return; }
    if (drillType === "pass_switch_reaction") {
        beginPassSwitchReactionRound();
        return;
    }

    const candidates = getGoodTargetCandidates();
    const provisionalTarget = chooseRandomTarget(candidates);

    if (drillType === "route_reaction" || drillType === "switch_and_cover") {
        activeRoute = buildRouteForTarget(provisionalTarget);

        // The catch point determines the responsible defender. This is what
        // makes the route itself, rather than a highlighted icon, the cue.
        const responsibleDefender = chooseResponsibleDefender(activeRoute.catchPoint);
        targetDefenderId = responsibleDefender.id;
        lastTargetDefenderId = responsibleDefender.id;

        createRouteVisuals(activeRoute);
        renderDefenders();
        setFeedback("Watch the receiver. Be ready for the route break...", "info");
        flickDetails.textContent = "The correct defender will not light up. Read where the route is entering coverage.";
        movementDetails.textContent = drillType === "switch_and_cover"
            ? "Move your defender now. At the route break, flick the right stick while continuing to move."
            : "Move your defender with the left stick and flick at the route break.";
        return;
    }

    targetDefenderId = provisionalTarget.id;
    lastTargetDefenderId = provisionalTarget.id;
    roundLocked = false;
    roundStartedAt = performance.now();

    renderDefenders();
    setFeedback("Flick toward the pulsing defender!", "info");
    flickDetails.textContent = "Center the right stick, then make one quick flick.";

    if (reactionWindowMs > 0) {
        setPauseAwareTimer("round", handleReactionTimeout, reactionWindowMs);
    }
}

function getGoodTargetCandidates() {
    const current = getDefender(currentControlledId);
    const available = defenders.filter(defender => defender.id !== currentControlledId);

    // Prefer targets with enough angular separation to reduce unfairly
    // ambiguous right-stick selections.
    const separated = available.filter(candidate => {
        const candidateAngle = angleFromTo(current, candidate);
        const otherCandidates = available.filter(other => other.id !== candidate.id);

        if (otherCandidates.length === 0) return true;

        const nearestOtherAngle = Math.min(...otherCandidates.map(other =>
            angularDifferenceDegrees(candidateAngle, angleFromTo(current, other))
        ));

        return nearestOtherAngle >= 12;
    });

    return separated.length >= 2 ? separated : available;
}

function chooseRandomTarget(candidates) {
    let pool = candidates;

    if (pool.length > 1 && lastTargetDefenderId) {
        const withoutRepeat = pool.filter(defender => defender.id !== lastTargetDefenderId);
        if (withoutRepeat.length > 0) pool = withoutRepeat;
    }

    return pool[Math.floor(Math.random() * pool.length)];
}

function startAnimationLoop() {
    stopAnimationLoop();
    lastAnimationTimestamp = null;

    const loop = timestamp => {
        if (!gameRunning) return;

        // Keep requestAnimationFrame alive, but freeze controller input,
        // defender movement, receiver routes, and the pass clock.
        if (practicePaused) {
            lastAnimationTimestamp = timestamp;
            animationId = requestAnimationFrame(loop);
            return;
        }

        const deltaMs = lastAnimationTimestamp === null
            ? 0
            : Math.min(50, Math.max(0, timestamp - lastAnimationTimestamp));
        lastAnimationTimestamp = timestamp;

        checkControllerInput();
        updateControlledMovement(deltaMs);
        if (fullMode()) updateFullPlay(timestamp, deltaMs);
        else updateRouteAnimation(timestamp);
        updatePassSwitchReaction(timestamp);
        updateCoverHud(timestamp);
        animationId = requestAnimationFrame(loop);
    };

    animationId = requestAnimationFrame(loop);
}

function stopAnimationLoop() {
    if (animationId !== null) {
        cancelAnimationFrame(animationId);
        animationId = null;
    }
    lastAnimationTimestamp = null;
}

function updateRouteAnimation(timestamp) {
    if (!activeRoute || activeRoute.frozen) return;

    const elapsed = Math.max(0, timestamp - activeRoute.startedAt);
    const breakTime = activeRoute.breakDuration;

    if (elapsed < breakTime) {
        const progress = clamp(elapsed / breakTime, 0, 1);
        const position = interpolatePoint(activeRoute.start, activeRoute.breakPoint, easeInOut(progress));
        setReceiverPosition(position);
        updateRouteTrail([activeRoute.start, position]);
        return;
    }

    if (!activeRoute.breakTriggered) {
        triggerRouteBreak(timestamp);
    }

    const finishDuration = activeRoute.finishDuration;
    const progress = clamp((elapsed - breakTime) / finishDuration, 0, 1);
    const position = interpolatePoint(activeRoute.breakPoint, activeRoute.catchPoint, easeOut(progress));

    setReceiverPosition(position, true);
    updateRouteTrail([activeRoute.start, activeRoute.breakPoint, position]);

    if (progress >= 1) {
        activeRoute.completed = true;

        if (drillType === "switch_and_cover" && !coverResolved) {
            resolveCoverPlay();
        }
    }
}

function triggerRouteBreak(timestamp) {
    if (!activeRoute || activeRoute.breakTriggered) return;

    activeRoute.breakTriggered = true;
    roundLocked = drillType === "pass_switch_reaction";
    roundStartedAt = timestamp;
    if (drillType === "pass_switch_reaction") {
        activeRoute.passArrivalAt = activeRoute.startedAt + activeRoute.breakDuration + activeRoute.finishDuration;
    }

    showCatchPoint(activeRoute.catchPoint);
    setFeedback(`${activeRoute.name} break! Switch to the defender responsible for that area.`, "info");
    flickDetails.textContent = "The reaction clock started at the route break. Flick once, then return the stick to center.";

    if (drillType === "switch_and_cover") {
        activeRoute.passArrivalAt = timestamp + activeRoute.finishDuration;
        showCoverHud();
        coverPhaseLabel.textContent = "Flick to the responsible defender, then close on the catch area.";
        movementDetails.textContent = "Keep moving with the left stick while flicking toward the responsible defender.";
    }

    if (reactionWindowMs > 0) {
        setPauseAwareTimer("round", handleReactionTimeout, reactionWindowMs);
    }
}

function checkControllerInput() {
    if (!modeSelect.value.startsWith("controller")) {
        lastPsHomePressed = false;
        return;
    }

    const gamepad = getActiveGamepad();
    if (!gamepad) {
        leftStickVector = { x: 0, y: 0 };
        updateLeftStickMonitor(0, 0);
        lastPsHomePressed = false;
        controllerStatus.textContent = "No controller detected.";
        controllerStatus.classList.remove("connected");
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

    const xPressed = Boolean(gamepad.buttons[PS_X_BUTTON_INDEX]?.pressed);
    const circlePressed = Boolean(gamepad.buttons[PS_CIRCLE_BUTTON_INDEX]?.pressed);
    const squarePressed = Boolean(gamepad.buttons[PS_SQUARE_BUTTON_INDEX]?.pressed);
    const trianglePressed = Boolean(gamepad.buttons[PS_TRIANGLE_BUTTON_INDEX]?.pressed);

    // Read the left stick before interpreting a pre-snap Circle press.
    if (drillType === "pass_switch_reaction") {
        if (circlePressed && !lastCirclePressed) handlePassReactionCircle();
        if (trianglePressed && !lastTrianglePressed) handlePassReactionButton("play_ball", true);
        if (!trianglePressed && lastTrianglePressed) handlePassReactionButton("play_ball", false);
        if (squarePressed && !lastSquarePressed) handlePassReactionButton("swat", true);
        if (!squarePressed && lastSquarePressed) handlePassReactionButton("swat", false);
        if (xPressed && !lastXPressed) handlePassReactionButton("safe", true);
        if (!xPressed && lastXPressed) handlePassReactionButton("safe", false);
    }

    lastXPressed = xPressed;
    const previousCirclePressed = lastCirclePressed;
    lastCirclePressed = circlePressed;
    lastSquarePressed = squarePressed;
    lastTrianglePressed = trianglePressed;

    const rawLeftX = gamepad.axes[LEFT_STICK_X_AXIS] || 0;
    const rawLeftY = gamepad.axes[LEFT_STICK_Y_AXIS] || 0;
    const movementVector = applyRadialDeadzone(rawLeftX, rawLeftY, LEFT_STICK_DEADZONE);
    leftStickVector = canMoveControlledDefender() ? movementVector : { x: 0, y: 0 };
    if (fullMode()) {
        const preSnap = fullPlay && !fullPlay.done && performance.now() < fullPlay.start;
        if (preSnap) {
            // A held Circle can select once when the stick is directed, even
            // if Circle was pressed before the stick. Release to select again.
            if (!circlePressed) fullPlay.preSnapSwitchUsed = false;
            if (circlePressed && !fullPlay.preSnapSwitchUsed && Math.hypot(movementVector.x, movementVector.y) >= 0.35) {
                const chosen = chooseDefenderFromDirection(movementVector.x, movementVector.y);
                if (chosen && chosen.angleDifference <= 65) {
                    currentControlledId = chosen.id;
                    fullPlay.preSnapSwitchUsed = true;
                    renderDefenders();
                    flickDetails.textContent = "Selected " + chosen.role + " — release Circle, then move with the left stick.";
                }
            }
            if (circlePressed) leftStickVector = { x: 0, y: 0 };
        } else if (circlePressed && !previousCirclePressed) {
            fullCircle();
        }
        fullTriangle(trianglePressed);
    }
    updateLeftStickMonitor(leftStickVector.x, leftStickVector.y);

    const rawX = gamepad.axes[RIGHT_STICK_X_AXIS] || 0;
    const rawY = gamepad.axes[RIGHT_STICK_Y_AXIS] || 0;
    const vector = applyRadialDeadzone(rawX, rawY, 0.10);
    const magnitude = Math.hypot(vector.x, vector.y);

    updateStickMonitor(vector.x, vector.y);

    if (drillType === "pass_switch_reaction") {
        const hitStickUpNow = vector.y <= -0.72 && magnitude >= FLICK_THRESHOLD;

        if (hitStickUpNow && !lastHitStickUp) {
            handlePassReactionFinish("hit_stick");
        }

        lastHitStickUp = hitStickUpNow;
        stickStatus.textContent = hitStickUpNow
            ? "Right stick: HIT STICK ↑"
            : "Right stick: ↑ = Hit Stick after the throw";
        return;
    }

    lastHitStickUp = false;

    if (magnitude <= NEUTRAL_THRESHOLD) {
        waitingForNeutral = false;
        stickStatus.textContent = "Right stick: centered and ready";
        return;
    }

    // Moving or holding the stick before a route breaks should not create an
    // instant switch when the cue appears. The user must re-center first.
    if (roundLocked) {
        waitingForNeutral = true;
        stickStatus.textContent = "Right stick: return to center";
        return;
    }

    if (waitingForNeutral || drillComplete) {
        stickStatus.textContent = waitingForNeutral
            ? "Right stick: return to center"
            : "Right stick: flick detected";
        return;
    }

    if (magnitude >= FLICK_THRESHOLD) {
        waitingForNeutral = true;
        processFlick(vector.x, vector.y);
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

function processFlick(rawX, rawY) {
    if (fullMode()) { fullFlick(rawX, rawY); return; }
    if (
        practicePaused ||
        !gameRunning ||
        drillComplete ||
        roundLocked ||
        !targetDefenderId
    ) {
        return;
    }

    const magnitude = Math.hypot(rawX, rawY);
    if (magnitude < MIN_DIRECTION_MAGNITUDE) return;

    roundLocked = true;
    clearRoundTimer();

    const direction = {
        x: rawX / magnitude,
        y: rawY / magnitude,
    };

    const reactionMs = Math.round(performance.now() - roundStartedAt);
    const selected = chooseDefenderFromDirection(direction.x, direction.y);
    const target = getDefender(targetDefenderId);
    const current = getDefender(currentControlledId);
    const routeName = activeRoute ? activeRoute.name : null;

    selectedDefenderId = selected ? selected.id : null;
    totalReactionMs += reactionMs;
    measuredReactionCount++;

    const targetVector = normalizeVector(target.x - current.x, target.y - current.y);
    const angleError = Math.round(vectorAngleDifferenceDegrees(direction, targetVector));
    const isCorrect = Boolean(selected && selected.id === target.id);

    showFlickArrow(current, direction, isCorrect);

    if (drillType === "switch_and_cover") {
        if (isCorrect) {
            switchCorrectCount++;
        }

        pendingCoverAttempt = {
            reactionMs,
            selectedId: selected ? selected.id : null,
            targetId: target.id,
            routeName,
            angleError,
            isCorrect,
        };

        if (selected) {
            currentControlledId = selected.id;
            coverPhaseActive = true;
        }

        renderDefenders(isCorrect, false);
        updateScoreboard();

        if (isCorrect) {
            setFeedback(
                `Correct switch to ${target.role}! Now close on the catch area with the left stick.`,
                "good"
            );
            flickDetails.textContent = `${reactionMs} ms · ${angleError}° off target. Right-stick job complete.`;
        } else {
            const selectedName = selected ? selected.role : "no defender";
            setFeedback(
                `Wrong switch to ${selectedName}. Recover by moving him into the catch area!`,
                "bad"
            );
            flickDetails.textContent = `${target.role} was responsible, but Madden gave you ${selectedName}. Try to save the play.`;
        }

        movementDetails.textContent = "Hold the left stick toward the orange circle before the pass meter empties.";
        return;
    }

    if (activeRoute) {
        activeRoute.frozen = true;
    }

    attempts++;

    if (isCorrect) {
        score++;
        streak++;
        bestStreak = Math.max(bestStreak, streak);

        const routeText = routeName ? `${routeName} · ` : "";
        setFeedback(
            `Correct switch to ${target.role}! ${routeText}${reactionMs} ms · ${angleError}° off target`,
            "good"
        );
        flickDetails.textContent = routeName
            ? `${routeName} entered ${target.role}'s area. Your flick was ${angleError}° from the exact target line.`
            : `Selected ${target.role}. Your flick was ${angleError}° from the exact target line.`;
        playSound(perfectSound);
    } else {
        streak = 0;
        const selectedName = selected ? selected.role : "no defender";
        const routeText = routeName ? ` on the ${routeName}` : "";

        setFeedback(
            `Wrong switch: ${selectedName}. ${target.role} was responsible${routeText}. ${reactionMs} ms · ${angleError}° off target`,
            "bad"
        );
        flickDetails.textContent = selected
            ? `Your direction selected ${selected.role}. The green ring reveals the correct defender: ${target.role}.`
            : `No eligible defender matched that flick. The green ring reveals ${target.role}.`;
        playSound(wrongSound);
    }

    updateScoreboard();
    renderDefenders(isCorrect, true);

    if (isDrillFinished()) {
        setPauseAwareTimer("next", finishDrill, ROUND_FEEDBACK_MS);
        return;
    }

    if (selected) {
        currentControlledId = selected.id;
    }

    scheduleNextRound();
}

function handleReactionTimeout() {
    if (practicePaused || !gameRunning || roundLocked || drillComplete) return;

    roundTimeoutId = null;
    roundLocked = true;
    attempts++;
    streak = 0;
    coverPhaseActive = false;
    coverResolved = drillType === "switch_and_cover";
    leftStickVector = { x: 0, y: 0 };
    updateLeftStickMonitor(0, 0);

    if (activeRoute) {
        activeRoute.frozen = true;
    }

    const target = getDefender(targetDefenderId);
    const routeText = activeRoute ? ` on the ${activeRoute.name}` : "";

    markCatchPointResult(false);
    renderDefenders(false, true);
    setFeedback(`Too slow! ${target.role} was responsible${routeText}.`, "bad");
    flickDetails.textContent = "The green ring reveals the correct defender. Return the right stick to center.";
    movementDetails.textContent = drillType === "switch_and_cover"
        ? "The reaction window expired before you could switch and close on the route."
        : "Move your defender with the left stick and flick at the route break.";
    playSound(wrongSound);
    updateScoreboard();
    hideCoverHud();

    if (isDrillFinished()) {
        setPauseAwareTimer("next", finishDrill, ROUND_FEEDBACK_MS);
        return;
    }

    scheduleNextRound();
}

function chooseDefenderFromDirection(x, y) {
    const current = getDefender(currentControlledId);
    const flickDirection = normalizeVector(x, y);
    let best = null;

    for (const baseDefender of defenders) {
        if (baseDefender.id === currentControlledId) continue;
        const defender = getDefender(baseDefender.id);

        const defenderDirection = normalizeVector(
            defender.x - current.x,
            defender.y - current.y
        );

        const angleDifference = vectorAngleDifferenceDegrees(
            flickDirection,
            defenderDirection
        );

        const distance = Math.hypot(defender.x - current.x, defender.y - current.y);

        // Direction is the main factor. Distance only breaks nearly identical
        // angles by slightly preferring the closer coverage defender.
        const selectionScore = angleDifference + (distance * 0.015);

        if (!best || selectionScore < best.selectionScore) {
            best = {
                ...defender,
                angleDifference,
                selectionScore,
            };
        }
    }

    return best;
}

function chooseResponsibleDefender(catchPoint) {
    let best = null;

    for (const baseDefender of defenders) {
        if (baseDefender.id === currentControlledId) continue;

        const defender = getDefender(baseDefender.id);
        const distance = Math.hypot(
            defender.x - catchPoint.x,
            defender.y - catchPoint.y
        );

        if (!best || distance < best.distance) {
            best = { ...defender, distance };
        }
    }

    return best;
}

function renderDefenders(lastAttemptWasCorrect = false, revealTarget = false) {
    defenderLayer.innerHTML = "";

    for (const baseDefender of defenders) {
        const defender = getDefender(baseDefender.id);
        const element = document.createElement("div");
        element.className = "defender";
        element.dataset.id = defender.id;
        element.dataset.role = defender.role;
        element.textContent = defender.role;
        element.style.left = defender.x + "%";
        element.style.top = defender.y + "%";

        if (defender.id === currentControlledId) {
            element.classList.add("controlled");
            if (coverPhaseActive) element.classList.add("moving-controlled");
        }

        if (
            drillType === "target_recognition" &&
            defender.id === targetDefenderId &&
            !roundLocked
        ) {
            element.classList.add("target");
        }

        if (revealTarget && defender.id === targetDefenderId) {
            element.classList.add("target-reveal");
        }

        if (defender.id === selectedDefenderId && roundLocked) {
            element.classList.add(lastAttemptWasCorrect ? "selected-correct" : "selected-wrong");
        }

        defenderLayer.appendChild(element);
    }
}

function buildRouteForTarget(target) {
    const catchPoint = getCatchPointForTarget(target);
    let start;
    let breakPoint;
    let name;
    let receiverLabel = "WR";

    switch (target.role) {
        case "FS": {
            const fromLeft = Math.random() < 0.5;
            start = { x: fromLeft ? 18 : 82, y: 88 };
            breakPoint = { x: fromLeft ? 29 : 71, y: 53 };
            name = "Post";
            break;
        }

        case "SS": {
            if (Math.random() < 0.5) {
                start = { x: 58, y: 88 };
                breakPoint = { x: 61, y: 55 };
                name = "Corner";
            } else {
                start = { x: 18, y: 88 };
                breakPoint = { x: 31, y: 59 };
                name = "Deep Crosser";
            }
            break;
        }

        case "LCB": {
            if (Math.random() < 0.5) {
                start = { x: 30, y: 88 };
                breakPoint = { x: 30, y: 52 };
                name = "Out";
            } else {
                start = { x: 42, y: 88 };
                breakPoint = { x: 38, y: 58 };
                name = "Corner";
            }
            break;
        }

        case "RCB": {
            if (Math.random() < 0.5) {
                start = { x: 70, y: 88 };
                breakPoint = { x: 70, y: 52 };
                name = "Out";
            } else {
                start = { x: 58, y: 88 };
                breakPoint = { x: 62, y: 58 };
                name = "Corner";
            }
            break;
        }

        case "NICKEL": {
            if (Math.random() < 0.5) {
                start = { x: 78, y: 88 };
                breakPoint = { x: 66, y: 68 };
                name = "Drag";
            } else {
                start = { x: 18, y: 88 };
                breakPoint = { x: 31, y: 67 };
                name = "Crosser";
            }
            receiverLabel = Math.random() < 0.35 ? "TE" : "WR";
            break;
        }

        case "MLB": {
            const fromLeft = Math.random() < 0.5;
            start = { x: fromLeft ? 20 : 80, y: 88 };
            breakPoint = { x: fromLeft ? 27 : 73, y: 66 };
            name = Math.random() < 0.5 ? "Dig" : "Hook-In";
            receiverLabel = Math.random() < 0.45 ? "TE" : "WR";
            break;
        }

        case "OLB":
        default: {
            if (Math.random() < 0.5) {
                start = { x: 20, y: 88 };
                breakPoint = { x: 34, y: 67 };
                name = "Crosser";
                receiverLabel = "TE";
            } else {
                start = { x: 84, y: 88 };
                breakPoint = { x: 78, y: 68 };
                name = "Flat";
                receiverLabel = "RB";
            }
            break;
        }
    }

    const breakDuration = routeSpeedMs * ROUTE_BREAK_FRACTION;
    const finishDuration = (drillType === "switch_and_cover" || drillType === "pass_switch_reaction")
        ? routeSpeedMs
        : routeSpeedMs * (1 - ROUTE_BREAK_FRACTION);

    return {
        name,
        receiverLabel,
        start,
        breakPoint,
        catchPoint,
        breakDuration,
        finishDuration,
        totalDuration: breakDuration + finishDuration,
        passArrivalAt: null,
        startedAt: performance.now(),
        breakTriggered: false,
        completed: false,
        frozen: false,
    };
}

function getCatchPointForTarget(target) {
    const routeOffsets = {
        FS: { x: 0, y: 4 },
        SS: { x: -1, y: 3 },
        LCB: { x: 4, y: 3 },
        RCB: { x: -4, y: 3 },
        NICKEL: { x: 2, y: 2 },
        MLB: { x: 0, y: -2 },
        OLB: { x: -2, y: 2 },
    };

    const coverOffsets = {
        FS: { x: Math.random() < 0.5 ? -7 : 7, y: 8 },
        SS: { x: -7, y: 7 },
        LCB: { x: 8, y: 6 },
        RCB: { x: -8, y: 6 },
        NICKEL: { x: 8, y: 3 },
        MLB: { x: Math.random() < 0.5 ? -8 : 8, y: -5 },
        OLB: { x: -8, y: 4 },
    };

    const offsets = (drillType === "switch_and_cover" || drillType === "pass_switch_reaction") ? coverOffsets : routeOffsets;

    const offset = offsets[target.role] || { x: 0, y: 0 };

    return {
        x: clamp(target.x + offset.x + randomBetween(-1.2, 1.2), 8, 92),
        y: clamp(target.y + offset.y + randomBetween(-1.2, 1.2), 11, 82),
    };
}

function createRouteVisuals(route) {
    receiverLayer.innerHTML = "";

    catchPointElement = document.createElement("div");
    catchPointElement.className = "catch-point";
    if (drillType === "switch_and_cover" || drillType === "pass_switch_reaction") {
        catchPointElement.classList.add("cover-zone");
    }
    catchPointElement.style.left = route.catchPoint.x + "%";
    catchPointElement.style.top = route.catchPoint.y + "%";

    receiverElement = document.createElement("div");
    receiverElement.className = "receiver";
    receiverElement.dataset.label = route.name;
    receiverElement.textContent = route.receiverLabel;

    receiverLayer.appendChild(catchPointElement);
    receiverLayer.appendChild(receiverElement);

    setReceiverPosition(route.start);
    updateRouteTrail([route.start]);
}

function clearRouteVisuals() {
    fullPlay = null;
    document.getElementById("footballField").classList.remove("full-field-mode");
    receiverLayer.innerHTML = "";
    routeTrail.setAttribute("points", "");
    receiverElement = null;
    catchPointElement = null;
    activeRoute = null;
    hideCoverHud();
}

function setReceiverPosition(point, isBreaking = false) {
    if (activeRoute) activeRoute.currentPoint = { ...point };
    if (!receiverElement) return;

    receiverElement.style.left = point.x + "%";
    receiverElement.style.top = point.y + "%";
    receiverElement.classList.toggle("breaking", isBreaking);
}

function showCatchPoint(point) {
    if (!catchPointElement) return;

    catchPointElement.style.left = point.x + "%";
    catchPointElement.style.top = point.y + "%";
    catchPointElement.classList.add("visible");
}

function updateRouteTrail(points) {
    const text = points
        .map(point => `${point.x.toFixed(2)},${point.y.toFixed(2)}`)
        .join(" ");

    routeTrail.setAttribute("points", text);
}

function showFlickArrow(current, direction, isCorrect) {
    const arrowLength = 24;
    const endX = clamp(current.x + direction.x * arrowLength, 3, 97);
    const endY = clamp(current.y + direction.y * arrowLength, 3, 97);

    flickArrow.setAttribute("x1", current.x);
    flickArrow.setAttribute("y1", current.y);
    flickArrow.setAttribute("x2", endX);
    flickArrow.setAttribute("y2", endY);
    flickArrow.classList.remove("correct-arrow", "wrong-arrow");
    flickArrow.classList.add("visible", isCorrect ? "correct-arrow" : "wrong-arrow");
}

function hideFlickArrow() {
    flickArrow.classList.remove("visible", "correct-arrow", "wrong-arrow");
}

function updateLeftStickMonitor(x, y) {
    const maxOffsetPercent = 36;
    const clampedX = clamp(x, -1, 1);
    const clampedY = clamp(y, -1, 1);

    leftStickDot.style.left = `${50 + clampedX * maxOffsetPercent}%`;
    leftStickDot.style.top = `${50 + clampedY * maxOffsetPercent}%`;

    const magnitude = Math.hypot(clampedX, clampedY);
    leftStickStatus.textContent = magnitude <= LEFT_STICK_DEADZONE
        ? "Left stick: centered"
        : `Left stick: ${directionName(clampedX, clampedY)}`;
}

function isMovementKey(key) {
    return ["w", "a", "s", "d"].includes(key.toLowerCase());
}

function getKeyboardMovementVector() {
    let x = 0;
    let y = 0;

    if (pressedMovementKeys.has("a")) x -= 1;
    if (pressedMovementKeys.has("d")) x += 1;
    if (pressedMovementKeys.has("w")) y -= 1;
    if (pressedMovementKeys.has("s")) y += 1;

    return normalizeVector(x, y);
}

function canMoveControlledDefender() {
    if (fullMode()) return gameRunning && !practicePaused && !drillComplete && !!fullPlay && !fullPlay.done;
    if (!gameRunning || practicePaused || drillComplete || coverResolved || !activeRoute || activeRoute.frozen) return false;
    if (drillType === "pass_switch_reaction") return ["route", "throw", "play_ball"].includes(passReactionPhase);
    return drillType === "switch_and_cover" || drillType === "route_reaction";
}

function updateControlledMovement(deltaMs) {
    const passReactionMoving = drillType === "pass_switch_reaction" && passReactionPhase === "play_ball";
    if (!canMoveControlledDefender() || deltaMs <= 0 || !currentControlledId) return;

    const input = modeSelect.value === "keyboard"
        ? getKeyboardMovementVector()
        : leftStickVector;

    const magnitude = Math.min(1, Math.hypot(input.x, input.y));
    if (magnitude <= LEFT_STICK_DEADZONE) return;

    const direction = normalizeVector(input.x, input.y);

    if (passReactionMoving && !passReactionFirstMoveChecked && activeRoute?.catchPoint) {
        passReactionFirstMoveChecked = true;
        const controlledNow = getDefender(currentControlledId);
        const desired = normalizeVector(activeRoute.catchPoint.x - controlledNow.x, activeRoute.catchPoint.y - controlledNow.y);
        const moveError = vectorAngleDifferenceDegrees(direction, desired);
        passReactionMoveWasCorrect = moveError <= 70;
        movementDetails.textContent = passReactionMoveWasCorrect
            ? `First move: GOOD (${Math.round(moveError)}° from ball path). Now time your finish release.`
            : `First move: WRONG WAY (${Math.round(moveError)}° off). You can still recover!`;
    }

    const distance = DEFENDER_MOVE_SPEED * (deltaMs / 1000) * magnitude;
    const current = getDefender(currentControlledId);

    defenderPositions[currentControlledId] = {
        x: clamp(current.x + direction.x * distance, 4, 96),
        y: clamp(current.y + direction.y * distance, 9, 84),
    };

    updateDefenderElementPosition(currentControlledId);

    if (activeRoute && activeRoute.breakTriggered && activeRoute.catchPoint) {
        const moved = getDefender(currentControlledId);
        const remainingDistance = Math.hypot(
            moved.x - activeRoute.catchPoint.x,
            moved.y - activeRoute.catchPoint.y
        );
        movementDetails.textContent = passReactionArmed && drillType === "pass_switch_reaction"
            ? `${passReactionButtonLabel(passReactionArmed)} held — distance ${remainingDistance.toFixed(1)}. Release near arrival.`
            : remainingDistance <= COVERAGE_RADIUS
            ? "You are in position. Stay inside the catch area until the pass arrives."
            : `Close on the catch area — distance ${remainingDistance.toFixed(1)}.`;
    }
}

function updateDefenderElementPosition(defenderId) {
    const element = defenderLayer.querySelector(`[data-id="${defenderId}"]`);
    const defender = getDefender(defenderId);
    if (!element || !defender) return;

    element.style.left = defender.x + "%";
    element.style.top = defender.y + "%";
}

function showCoverHud() {
    coverHud.classList.remove("hidden");
    coverHud.classList.remove("urgent");
    passMeterFill.style.width = "100%";
}

function hideCoverHud() {
    coverHud.classList.add("hidden");
    coverHud.classList.remove("urgent");
    passTime.textContent = "--";
    passMeterFill.style.width = "100%";
}

function updateCoverHud(timestamp) {
    if (
        drillType !== "switch_and_cover" ||
        !activeRoute ||
        !activeRoute.breakTriggered ||
        coverResolved ||
        !activeRoute.passArrivalAt
    ) {
        return;
    }

    const remaining = Math.max(0, activeRoute.passArrivalAt - timestamp);
    const percent = clamp((remaining / activeRoute.finishDuration) * 100, 0, 100);

    passTime.textContent = `${Math.ceil(remaining)} ms`;
    passMeterFill.style.width = percent + "%";
    coverHud.classList.toggle("urgent", remaining <= 350);
}

function markCatchPointResult(defended) {
    if (!catchPointElement) return;
    catchPointElement.classList.remove("defended", "open");
    catchPointElement.classList.add(defended ? "defended" : "open");
}

function resolveCoverPlay() {
    if (practicePaused || drillType !== "switch_and_cover" || coverResolved) return;

    coverResolved = true;
    coverPhaseActive = false;
    roundLocked = true;
    clearRoundTimer();
    leftStickVector = { x: 0, y: 0 };
    updateLeftStickMonitor(0, 0);
    hideCoverHud();

    if (activeRoute) activeRoute.frozen = true;

    attempts++;

    const target = getDefender(targetDefenderId);
    const controlled = currentControlledId ? getDefender(currentControlledId) : null;
    const distance = controlled && activeRoute
        ? Math.hypot(
            controlled.x - activeRoute.catchPoint.x,
            controlled.y - activeRoute.catchPoint.y
        )
        : Infinity;
    const defended = Boolean(pendingCoverAttempt && distance <= COVERAGE_RADIUS);
    const switchWasCorrect = Boolean(pendingCoverAttempt && pendingCoverAttempt.isCorrect);

    if (defended) {
        score++;
        streak++;
        bestStreak = Math.max(bestStreak, streak);
        markCatchPointResult(true);

        if (switchWasCorrect) {
            setFeedback(
                `Perfect stop! Correct switch to ${target.role}, then closed the catch window.`,
                "good"
            );
            flickDetails.textContent = `${pendingCoverAttempt.reactionMs} ms reaction · ${pendingCoverAttempt.angleError}° directional error.`;
        } else {
            setFeedback(
                `Recovery stop! The switch was wrong, but you moved ${controlled.role} into position.`,
                "good"
            );
            flickDetails.textContent = `${target.role} was responsible. You recovered with ${controlled.role}.`;
        }

        movementDetails.textContent = `Defender finished ${distance.toFixed(1)} from the catch point.`;
        playSound(perfectSound);
    } else {
        streak = 0;
        markCatchPointResult(false);

        if (!pendingCoverAttempt) {
            setFeedback(`Pass completed — no switch before the ball arrived. ${target.role} was responsible.`, "bad");
            flickDetails.textContent = "Read the break sooner and make one quick right-stick flick.";
        } else if (switchWasCorrect) {
            setFeedback("Correct switch, but late coverage. The receiver stayed open.", "bad");
            flickDetails.textContent = `You selected ${target.role}, but did not reach the catch area before the pass.`;
        } else {
            const controlledName = controlled ? controlled.role : "no defender";
            setFeedback("Wrong switch and no recovery. The pass was completed.", "bad");
            flickDetails.textContent = `${target.role} was responsible; you controlled ${controlledName}.`;
        }

        movementDetails.textContent = Number.isFinite(distance)
            ? `Defender finished ${distance.toFixed(1)} from the catch point.`
            : "No defender reached the catch point.";
        playSound(wrongSound);
    }

    selectedDefenderId = pendingCoverAttempt && controlled ? controlled.id : null;
    renderDefenders(defended, true);
    updateScoreboard();

    if (isDrillFinished()) {
        setPauseAwareTimer("next", finishDrill, ROUND_FEEDBACK_MS);
        return;
    }

    scheduleNextRound();
}

function scheduleNextRound() {
    setPauseAwareTimer("next", () => {
        targetDefenderId = null;
        selectedDefenderId = null;
        clearRouteVisuals();
        renderDefenders();

        setPauseAwareTimer("next", beginNextRound, NEXT_TARGET_DELAY_MS);
    }, ROUND_FEEDBACK_MS);
}

function resetPassReactionState() {
    passReactionArmed = null;
    passReactionPhase = "idle";
    passReactionNeedsSwitch = false;
    passReactionBestDefenderId = null;
    passReactionThrowAt = 0;
    passReactionSwitchedAt = 0;
    passReactionFirstMoveChecked = false;
    passReactionSwitchWasCorrect = null;
    passReactionMoveWasCorrect = null;
}

function beginPassSwitchReactionRound() {
    resetPassReactionState();
    resetDefenderPositions();

    // Randomize who the user starts on so some throws require ○ and some do not.
    const startPool = defenders.filter(d => ["MLB", "NICKEL", "OLB", "FS", "SS"].includes(d.id));
    currentControlledId = startPool[Math.floor(Math.random() * startPool.length)].id;

    const routeTargets = defenders.filter(d => d.id !== currentControlledId);
    const provisional = chooseRandomTarget(routeTargets);
    activeRoute = buildRouteForTarget(provisional);
    activeRoute.passReaction = true;

    // For this drill, include the currently controlled defender when deciding who
    // is actually closest to the catch point. That creates the DON'T SWITCH reps.
    let best = null;
    for (const base of defenders) {
        const d = getDefender(base.id);
        const distance = Math.hypot(d.x - activeRoute.catchPoint.x, d.y - activeRoute.catchPoint.y);
        if (!best || distance < best.distance) best = { ...d, distance };
    }
    passReactionBestDefenderId = best.id;
    targetDefenderId = best.id;
    passReactionNeedsSwitch = best.id !== currentControlledId;

    createRouteVisuals(activeRoute);
    renderDefenders();
    roundLocked = true;
    coverPhaseActive = false;
    coverResolved = false;
    passReactionPhase = "route";
    setFeedback("Watch the route. Wait for the throw...", "info");
    flickDetails.textContent = "After the throw: ○ only if another defender should make the play. Then choose △ / □ / ✕ / RS↑.";
    movementDetails.textContent = "Move your defender during the route. Read the throw before deciding whether to switch.";
}

function updatePassSwitchReaction(timestamp) {
    if (drillType !== "pass_switch_reaction" || !activeRoute || practicePaused || drillComplete) return;

    if (activeRoute.breakTriggered && passReactionPhase === "route") {
        const closest = defenders.map(d => getDefender(d.id)).reduce((best, d) => {
            const distance = Math.hypot(d.x - activeRoute.catchPoint.x, d.y - activeRoute.catchPoint.y);
            return !best || distance < best.distance ? { ...d, distance } : best;
        }, null);
        passReactionBestDefenderId = closest.id;
        targetDefenderId = closest.id;
        passReactionNeedsSwitch = closest.id !== currentControlledId;
        passReactionPhase = "throw";
        passReactionThrowAt = timestamp;
        roundStartedAt = timestamp;
        coverPhaseActive = true;
        showCatchPoint(activeRoute.catchPoint);
        setFeedback("BALL OUT! Decide: ○ switch or stay on your defender!", "info");
        flickDetails.textContent = passReactionNeedsSwitch
            ? "Another defender is closer — react with ○."
            : "You are already the closest defender — DON'T press ○.";
        movementDetails.textContent = "Then finish the play: hold/release △ interception • □ swat • ✕ safe tackle • RS↑ Hit Stick.";
    }

    if ((passReactionPhase === "throw" || passReactionPhase === "play_ball") && activeRoute.completed && !coverResolved &&
        timestamp > activeRoute.passArrivalAt + PASS_REACTION_FINISH_GRACE_MS) {
        resolvePassReaction(false);
    }
}

function handlePassReactionCircle() {
    if (drillType !== "pass_switch_reaction" || !activeRoute || coverResolved) return;
    if (passReactionPhase !== "throw" && passReactionPhase !== "play_ball") return;

    if (passReactionSwitchWasCorrect !== null) return;
    const reactionMs = Math.round(performance.now() - passReactionThrowAt);
    if (passReactionNeedsSwitch) {
        currentControlledId = passReactionBestDefenderId;
        selectedDefenderId = currentControlledId;
        passReactionSwitchWasCorrect = true;
        passReactionSwitchedAt = performance.now();
        switchCorrectCount++;
        totalReactionMs += reactionMs;
        measuredReactionCount++;
        setFeedback(`Good ○ switch — ${reactionMs} ms. Now steer ${getDefender(currentControlledId).role} and choose your finish!`, "good");
        flickDetails.textContent = `○ reaction: ${reactionMs} ms.`;
    } else {
        // Simulate Madden taking you off the defender you already had.
        const alternatives = defenders
            .filter(d => d.id !== currentControlledId)
            .map(d => ({...getDefender(d.id), distance: Math.hypot(getDefender(d.id).x-activeRoute.catchPoint.x, getDefender(d.id).y-activeRoute.catchPoint.y)}))
            .sort((a,b) => a.distance-b.distance);
        if (alternatives[0]) currentControlledId = alternatives[0].id;
        selectedDefenderId = currentControlledId;
        passReactionSwitchWasCorrect = false;
        setFeedback("UNNECESSARY ○ SWITCH! You already had the best defender. Recover!", "bad");
        flickDetails.textContent = "Stay on your defender when he is already closest to the ball.";
    }
    passReactionPhase = "play_ball";
    renderDefenders(passReactionSwitchWasCorrect === true, false);
}

function handlePassReactionButton(action, held) {
    if (held) {
        if (!gameRunning || practicePaused || drillComplete || coverResolved || !activeRoute ||
            !["route", "throw", "play_ball"].includes(passReactionPhase)) return;
        passReactionArmed = action;
        flickDetails.textContent = `${passReactionButtonLabel(action)} held — keep steering; release near ball arrival.`;
    } else if (passReactionArmed === action) {
        passReactionArmed = null;
        handlePassReactionFinish(action);
    }
}

function passReactionButtonLabel(action) {
    return action === "play_ball" ? "△" : action === "swat" ? "□" : "✕";
}

function handlePassReactionFinish(action) {
    if (drillType !== "pass_switch_reaction" || !activeRoute || coverResolved) return;
    if (passReactionPhase !== "throw" && passReactionPhase !== "play_ball") return;

    const actionLabel =
        action === "play_ball" ? "△" :
        action === "swat" ? "□" :
        action === "safe" ? "✕" :
        "RS↑";

    if (passReactionNeedsSwitch && passReactionSwitchWasCorrect !== true) {
        setFeedback(`${actionLabel} too soon — you needed ○ first to get the defender nearest the play.`, "bad");
        resolvePassReaction(false, { action, reason: "missed_switch" });
        return;
    }

    if (!passReactionNeedsSwitch && passReactionSwitchWasCorrect === null) {
        // Correctly stayed on the original defender.
        passReactionSwitchWasCorrect = true;
        const reactionMs = Math.round(performance.now() - passReactionThrowAt);
        totalReactionMs += reactionMs;
        measuredReactionCount++;
    }

    const controlled = getDefender(currentControlledId);
    const now = performance.now();
    const arrival = activeRoute.passArrivalAt || now;
    const timingError = Math.abs(arrival - now);
    // Judge the final position, not a momentary wrong first movement.
    const movementOkay = true;

    if (action === "play_ball" || action === "swat") {
        const distance = Math.hypot(
            controlled.x - activeRoute.catchPoint.x,
            controlled.y - activeRoute.catchPoint.y
        );
        const inPosition = distance <= COVERAGE_RADIUS + (action === "swat" ? 4 : 2.5);
        const timingGood = timingError <= (action === "swat" ? 520 : 420);

        resolvePassReaction(inPosition && timingGood && movementOkay, {
            action,
            distance,
            timingError,
        });
        return;
    }

    // Tackle finishes are judged against the receiver's live position.
    const receiver = activeRoute.currentPoint || activeRoute.catchPoint;
    const receiverDistance = Math.hypot(
        controlled.x - receiver.x,
        controlled.y - receiver.y
    );

    const SAFE_TACKLE_RADIUS = COVERAGE_RADIUS + 3.0;
    const HIT_STICK_RADIUS = COVERAGE_RADIUS + 4.0;

    const tackleRadius =
        action === "hit_stick" ? HIT_STICK_RADIUS :
        SAFE_TACKLE_RADIUS;

    // Tackles should be made close to the catch/arrival moment.
    const timingWindow =
        action === "hit_stick" ? 390 :
        560;

    const inRange = receiverDistance <= tackleRadius;
    const timingGood = timingError <= timingWindow;

    let forcedFumble = false;
    if (action === "hit_stick" && inRange && timingGood && movementOkay) {
        // Training-only reward: better/closer hits have a larger fumble chance.
        const closeness = clamp(1 - receiverDistance / HIT_STICK_RADIUS, 0, 1);
        const fumbleChance = 0.18 + closeness * 0.42;
        forcedFumble = Math.random() < fumbleChance;
    }

    resolvePassReaction(inRange && timingGood && movementOkay, {
        action,
        distance: receiverDistance,
        timingError,
        forcedFumble,
    });
}

function resolvePassReaction(success, details = null) {
    if (coverResolved) return;
    coverResolved = true;
    coverPhaseActive = false;
    roundLocked = true;
    passReactionPhase = "resolved";
    passReactionArmed = null;
    clearRoundTimer();
    attempts++;
    if (activeRoute) activeRoute.frozen = true;

    if (success) {
        score++;
        streak++;
        bestStreak = Math.max(bestStreak, streak);

        const action = details?.action || "play_ball";

        if (action === "play_ball") {
            setFeedback("INTERCEPTION! Good positioning and △ timing.", "good");
            movementDetails.textContent =
                `Ball play: ${details.distance.toFixed(1)} from catch point · △ ${Math.round(details.timingError)} ms from arrival.`;
        } else if (action === "swat") {
            setFeedback("PASS DEFLECTED! □ swatted the ball.", "good");
            movementDetails.textContent =
                `Swat: ${details.distance.toFixed(1)} from catch point · ${Math.round(details.timingError)} ms from arrival.`;
        } else if (action === "safe") {
            setFeedback("SAFE TACKLE! ✕ wrapped up the receiver.", "good");
            movementDetails.textContent =
                `Safe tackle: ${details.distance.toFixed(1)} from receiver · ${Math.round(details.timingError)} ms from arrival.`;
        } else {
            setFeedback(
                details.forcedFumble
                    ? "HIT STICK! FUMBLE FORCED!"
                    : "HIT STICK! Big stop.",
                "good"
            );
            movementDetails.textContent =
                `Hit Stick: ${details.distance.toFixed(1)} from receiver · ${Math.round(details.timingError)} ms from arrival.` +
                (details.forcedFumble ? " • FORCED FUMBLE" : "");
        }

        playSound(perfectSound);
    } else {
        streak = 0;

        const action = details?.action || null;
        if (!details || details.reason === "missed_switch") {
            setFeedback(details?.reason === "missed_switch" ? "Missed switch — press ○ before the finish when another defender is closer." : "Pass completed — no defensive finish in time.", "bad");
        } else if (action === "play_ball") {
            if (details.distance > COVERAGE_RADIUS + 2.5) {
                setFeedback("Missed play — you were not close enough to the catch point when you released △.", "bad");
            } else {
                setFeedback("△ release timing was off. Release closer to ball arrival.", "bad");
            }
        } else if (action === "swat") {
            setFeedback("Missed □ swat — get closer to the catch point and release near ball arrival.", "bad");
        } else if (action === "safe") {
            setFeedback("Missed ✕ safe tackle — close the space and wrap up near the catch.", "bad");
        } else if (action === "hit_stick") {
            setFeedback("WHIFFED HIT STICK — RS↑ needs a close angle and good timing.", "bad");
        } else {
            setFeedback("Pass completed — no defensive finish in time.", "bad");
        }

        if (Number.isFinite(details?.distance) && Number.isFinite(details?.timingError)) {
            movementDetails.textContent = `Distance: ${details.distance.toFixed(1)} · Timing error: ${Math.round(details.timingError)} ms.`;
        }
        playSound(wrongSound);
    }

    selectedDefenderId = currentControlledId;
    renderDefenders(success, true);
    updateScoreboard();

    if (isDrillFinished()) {
        setPauseAwareTimer("next", finishDrill, ROUND_FEEDBACK_MS);
        return;
    }
    scheduleNextRound();
}

function updateStickMonitor(x, y) {
    const maxOffsetPercent = 36;
    const clampedX = clamp(x, -1, 1);
    const clampedY = clamp(y, -1, 1);

    stickDot.style.left = `${50 + clampedX * maxOffsetPercent}%`;
    stickDot.style.top = `${50 + clampedY * maxOffsetPercent}%`;

    const magnitude = Math.hypot(clampedX, clampedY);
    stickStatus.textContent = magnitude <= NEUTRAL_THRESHOLD
        ? "Right stick: centered"
        : `Right stick: ${directionName(clampedX, clampedY)}`;
}

function updateScoreboard() {
    const coverMode = drillType === "switch_and_cover" || fullMode();
    const passReactionMode = drillType === "pass_switch_reaction";

    scoreLabel.textContent = passReactionMode ? "Stops" : (coverMode ? "Stops" : "Correct");
    accuracyLabel.textContent = passReactionMode ? "Success Rate" : (coverMode ? "Stop Rate" : "Accuracy");
    switchScoreItem.classList.toggle("hidden", !(coverMode || passReactionMode));

    scoreEl.textContent = score;
    switchScoreItem.firstChild.textContent = fullMode() ? "Switches: " : "Correct Switches: ";
    switchCorrectEl.textContent = switchCorrectCount;
    attemptsEl.textContent = attempts;
    streakEl.textContent = streak;
    bestStreakEl.textContent = bestStreak;

    const accuracy = attempts === 0 ? 0 : Math.round((score / attempts) * 100);
    accuracyEl.textContent = accuracy + "%";

    const averageReaction = measuredReactionCount === 0
        ? null
        : Math.round(totalReactionMs / measuredReactionCount);

    averageReactionEl.textContent = averageReaction === null
        ? "--"
        : averageReaction + " ms";
}
function isDrillFinished() {
    if (drillLength === "free") return false;
    return attempts >= parseInt(drillLength, 10);
}

function finishDrill() {
    if (drillComplete) return;

    drillComplete = true;
    gameRunning = false;
    roundLocked = true;
    practicePaused = false;
    pauseStartedAt = 0;
    clearAllTimers();

    if (window.WurdPracticeControls?.isPaused()) {
        window.WurdPracticeControls.setPaused(false);
    }
    stopAnimationLoop();

    targetDefenderId = null;
    selectedDefenderId = null;
    clearRouteVisuals();
    renderDefenders();
    hideFlickArrow();

    const accuracy = attempts === 0 ? 0 : Math.round((score / attempts) * 100);
    const averageReaction = measuredReactionCount === 0
        ? 0
        : Math.round(totalReactionMs / measuredReactionCount);

    const resultWord = drillType === "switch_and_cover" ? "stops" : "correct";
    const switchText = drillType === "switch_and_cover"
        ? ` · ${switchCorrectCount} correct switches`
        : "";

    setFeedback(
        `Drill Complete! ${score}/${attempts} ${resultWord} · ${accuracy}%${switchText} · ${averageReaction || "--"} average reaction`,
        "good"
    );

    flickDetails.textContent = `Best streak: ${bestStreak}. Press Start New Drill to practice again.`;
    startBtn.textContent = "Start New Drill";

    logPracticeResult({ accuracy, averageReaction });
}

function clearAllTimers() {
    clearRoundTimer();
    clearPauseAwareTimer("next");

    for (const timerId of countdownTimerIds) {
        clearTimeout(timerId);
    }

    countdownTimerIds = [];
}

function clearRoundTimer() {
    clearPauseAwareTimer("round");
}

function getDefender(id) {
    const base = defenders.find(defender => defender.id === id);
    if (!base) return null;

    const position = defenderPositions[id] || { x: base.x, y: base.y };
    return { ...base, x: position.x, y: position.y };
}

function resetDefenderPositions() {
    defenderPositions = {};
    for (const defender of defenders) {
        defenderPositions[defender.id] = { x: defender.x, y: defender.y };
    }
}

function angleFromTo(from, to) {
    return Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
}

function normalizeVector(x, y) {
    const magnitude = Math.hypot(x, y);
    if (magnitude === 0) return { x: 0, y: 0 };
    return { x: x / magnitude, y: y / magnitude };
}

function vectorAngleDifferenceDegrees(first, second) {
    const dot = clamp(first.x * second.x + first.y * second.y, -1, 1);
    return Math.acos(dot) * 180 / Math.PI;
}

function angularDifferenceDegrees(first, second) {
    let difference = Math.abs(first - second) % 360;
    if (difference > 180) difference = 360 - difference;
    return difference;
}

function applyRadialDeadzone(x, y, deadzone) {
    const magnitude = Math.hypot(x, y);
    if (magnitude <= deadzone) return { x: 0, y: 0 };

    const normalizedMagnitude = Math.min(1, (magnitude - deadzone) / (1 - deadzone));
    return {
        x: (x / magnitude) * normalizedMagnitude,
        y: (y / magnitude) * normalizedMagnitude,
    };
}

function directionName(x, y) {
    const angle = Math.atan2(y, x) * 180 / Math.PI;

    if (angle >= -22.5 && angle < 22.5) return "right";
    if (angle >= 22.5 && angle < 67.5) return "down-right";
    if (angle >= 67.5 && angle < 112.5) return "down";
    if (angle >= 112.5 && angle < 157.5) return "down-left";
    if (angle >= 157.5 || angle < -157.5) return "left";
    if (angle >= -157.5 && angle < -112.5) return "up-left";
    if (angle >= -112.5 && angle < -67.5) return "up";
    return "up-right";
}

function keyboardVectorForKey(key) {
    const normalizedKey = key.toLowerCase();
    const vectors = {
        arrowup: { x: 0, y: -1 },
        arrowdown: { x: 0, y: 1 },
        arrowleft: { x: -1, y: 0 },
        arrowright: { x: 1, y: 0 },
        q: normalizeVector(-1, -1),
        e: normalizeVector(1, -1),
        z: normalizeVector(-1, 1),
        c: normalizeVector(1, 1),
    };

    return vectors[normalizedKey] || null;
}

function interpolatePoint(first, second, progress) {
    return {
        x: first.x + (second.x - first.x) * progress,
        y: first.y + (second.y - first.y) * progress,
    };
}

function easeInOut(value) {
    return value < 0.5
        ? 2 * value * value
        : 1 - Math.pow(-2 * value + 2, 2) / 2;
}

function easeOut(value) {
    return 1 - Math.pow(1 - value, 3);
}

function randomBetween(minimum, maximum) {
    return minimum + Math.random() * (maximum - minimum);
}

function setFeedback(message, type) {
    feedback.textContent = message;
    feedback.classList.remove("good", "bad", "info");
    if (type) feedback.classList.add(type);
}

function showControllerConnected(gamepad) {
    controllerStatus.textContent = `Controller connected: ${gamepad.id}`;
    controllerStatus.classList.add("connected");
}

function updateModeHelp() {
    if (modeSelect.value === "keyboard") {
        controllerStatus.textContent = "Keyboard test mode selected.";
        controllerStatus.classList.remove("connected");
    } else {
        const gamepad = getActiveGamepad();
        if (gamepad) {
            showControllerConnected(gamepad);
        } else {
            controllerStatus.textContent = "Waiting for controller...";
            controllerStatus.classList.remove("connected");
        }
    }
}

function updateDrillTypeHelp() {
    const selectedType = drillTypeSelect.value;
    const passReactionMode = selectedType === "pass_switch_reaction";
    const routeMode = selectedType === "full_field" || selectedType === "route_reaction" || selectedType === "switch_and_cover" || passReactionMode;
    const coverMode = selectedType === "switch_and_cover";
    routeSpeedSelect.disabled = !routeMode;

    practiceInstructions.textContent = passReactionMode
        ? "Move your defender during the route. When the QB throws, decide instantly: press ○ only if another defender is closer. Then steer into the play and hold and release △ to intercept, □ to swat, ✕ to tackle near ball arrival, or Right Stick Up for a Hit Stick."
        : coverMode
            ? "Move your defender from the start of the route. At the break, flick the right stick toward the responsible defender while continuing to move with the left stick."
            : selectedType === "route_reaction"
                ? "Move your defender with the left stick while reading the route. At the break, flick toward the responsible defender."
                : "Find the pulsing coverage defender and flick the right stick toward him. The selected defender becomes your controlled defender for the next repetition.";

    const showLeftStick = routeMode;
    leftStickPanel.classList.toggle("hidden", !showLeftStick);
    leftStickStatus.classList.toggle("hidden", !showLeftStick);
    if (!coverMode) hideCoverHud();

    document.getElementById("fullSettings").classList.toggle("hidden", selectedType !== "full_field");
    if (selectedType === "full_field") practiceInstructions.textContent = "Before the snap, use Circle + left stick to select defenders; release Circle and move them. After seven seconds, read all five routes and switch with the right stick. Once the ball is thrown, Circle selects the closest defender to the catch point. Hold Triangle and release in the green zone.";
    drillType = selectedType;
    updateScoreboard();
}
function playSound(sound) {
    sound.currentTime = 0;
    sound.play().catch(error => {
        console.log("Practice sound failed:", error);
    });
}

function logPracticeStart() {
    fetch("/api/switch-stick-practice-start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            mode: modeSelect.value,
            drillType: drillTypeSelect.value,
            routeSpeed: routeSpeedSelect.value,
            reactionWindow: reactionWindowSelect.value,
            drillLength: drillLengthSelect.value,
        }),
    }).catch(error => {
        console.log("Switch Stick start tracking failed:", error);
    });
}

function logPracticeResult({ accuracy, averageReaction }) {
    fetch("/api/switch-stick-practice-result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            mode: modeSelect.value,
            drillType: drillTypeSelect.value,
            routeSpeed: routeSpeedSelect.value,
            reactionWindow: reactionWindowSelect.value,
            drillLength: drillLengthSelect.value,
            score,
            attempts,
            accuracy,
            averageReaction,
            bestStreak,
            switchCorrectCount,
            stops: drillType === "switch_and_cover" ? score : null,
        }),
    }).catch(error => {
        console.log("Switch Stick result tracking failed:", error);
    });
}

function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
}

resetDefenderPositions();
renderDefenders();
updateScoreboard();
updateModeHelp();
updateDrillTypeHelp();
updateStickMonitor(0, 0);
updateLeftStickMonitor(0, 0);

// Full-field coverage: simplified man assignments plus two deep help defenders.
function fullMarker(cls, text, point) {
    const el = document.createElement("div");
    el.className = cls; el.textContent = text;
    receiverLayer.appendChild(el); fullPlace(el, point); return el;
}
function fullPlace(el, p) { el.style.left = p.x + "%"; el.style.top = p.y + "%"; }
function fullDistance(a,b) { return Math.hypot(a.x-b.x, a.y-b.y); }
function fullRoutePosition(r, t) {
    const d = Math.max(0,t) * r.speed;
    const a = fullDistance(r.points[0],r.points[1]);
    const b = fullDistance(r.points[1],r.points[2]);
    if (d < a) return interpolatePoint(r.points[0],r.points[1],d/a);
    return interpolatePoint(r.points[1],r.points[2],clamp((d-a)/Math.max(b,1),0,1));
}
function beginFullPlay() {
    currentControlledId = "MLB";
    const speed = 8 * 1050 / routeSpeedMs;
    const starts = [["WR1",13,70,"LCB"],["WR2",87,70,"RCB"],["WR3",30,70,"NICKEL"],["TE",68,70,"OLB"],["HB",53,81,"MLB"]];
    const types = ["Streak","Post","Corner","Out","In"].sort(() => Math.random()-.5);
    const routes = starts.map(([name,x,y,assignment],i) => {
        const type = types[i]; const inward = x < 50 ? 1 : -1;
        const mid = {x,y:y-(name === "HB" ? 18 : 16)};
        const end = {x:clamp(x+({Streak:0,Post:20,Corner:-16,Out:-19,In:24}[type])*inward,5,95), y: type === "Streak" ? 10 : type === "Post" || type === "Corner" ? 15 : mid.y};
        const r = {name,assignment,type,points:[{x,y},mid,end],speed,position:{x,y}};
        r.lag = randomBetween(650,1500)/1000; r.coverSpeed = randomBetween(48,75)/100*speed; r.leverage = randomBetween(-5,5);
        r.el = fullMarker("receiver full-receiver",name,r.position); return r;
    });
    document.getElementById("footballField").classList.add("full-field-mode");
    const qb = {x:46,y:78}; fullMarker("full-qb","QB",qb);
    const ball = fullMarker("full-ball","",qb);
    const meter = fullMarker("full-catch-meter hidden","",qb);
    meter.innerHTML = '<span class="full-catch-green"></span><span class="full-catch-needle"></span>';
    defenderPositions = {LCB:{x:13,y:62},RCB:{x:87,y:62},NICKEL:{x:30,y:60},OLB:{x:68,y:61},MLB:{x:50,y:65},FS:{x:34,y:31},SS:{x:70,y:31}};
    fullPlay = {start:performance.now()+FULL_PRE_SNAP_MS,snapped:false,preSnapSwitchUsed:false,routes,qb,ball,meter,triangleHeld:false,catchAttempt:null,throwMs:randomBetween(6500,8500)*routeSpeedMs/1050,flightMs:2200,assist:document.getElementById("fullAssist").value,done:false,air:false,visited:new Set(["MLB"])};
    roundLocked = true; coverResolved = false; renderDefenders(); showCoverHud();
    setFeedback("PRE-SNAP — adjust your defense before the ball is hiked.","info");
    flickDetails.textContent = "Hold Circle + aim left stick to select a defender.";
    movementDetails.textContent = "Release Circle and move with the left stick. Repeat to adjust other defenders.";
    coverPhaseLabel.textContent = "PRE-SNAP — Circle + left stick";
    passTime.textContent = "4.0 s";
}
function fullFlick(x,y) {
    if (!fullPlay || fullPlay.done || fullPlay.air || practicePaused || roundLocked) return;
    const chosen = chooseDefenderFromDirection(x,y);
    if (!chosen || chosen.angleDifference > 65) return;
    currentControlledId = chosen.id; fullPlay.visited.add(chosen.id); switchCorrectCount++;
    renderDefenders(); updateScoreboard();
}
function fullCircle() {
    const p = fullPlay;
    if (!p || !p.air || p.done || practicePaused) return;
    const closest = defenders.map(d=>getDefender(d.id)).sort((a,b)=>fullDistance(a,p.catchPoint)-fullDistance(b,p.catchPoint))[0];
    if (closest.id !== currentControlledId) {
        currentControlledId = closest.id; switchCorrectCount++; renderDefenders();
        if (!p.circleMeasured) { totalReactionMs += Math.max(0,performance.now()-p.start-p.throwMs); measuredReactionCount++; p.circleMeasured=true; }
        updateScoreboard();
    }
    flickDetails.textContent = "Circle: closest to projected catch point — " + closest.role;
}
function updateFullPlay(now,dt) {
    const p=fullPlay; if (!p || p.done) return;
    if (now < p.start) {
        const remaining = p.start - now;
        coverPhaseLabel.textContent = "PRE-SNAP — Circle + left stick";
        passTime.textContent = (remaining/1000).toFixed(1)+" s";
        passMeterFill.style.width = clamp(remaining/FULL_PRE_SNAP_MS*100,0,100)+"%";
        return; // Receivers, ball and automatic defenders remain stationary.
    }
    if (!p.snapped) {
        p.snapped = true;
        p.visited = new Set([currentControlledId]);
        roundLocked = false;
        waitingForNeutral = true;
        setFeedback("SNAP — read all five routes and switch freely.","info");
        flickDetails.textContent = "Right stick: switch repeatedly before the throw.";
        movementDetails.textContent = "Left stick: position your defender. Stay between the receiver and the deep field.";
    }
    const elapsed=Math.max(0,now-p.start);
    for (const r of p.routes) { r.position=fullRoutePosition(r,elapsed/1000); fullPlace(r.el,r.position); }
    if (p.assist === "auto") {
        for (const base of defenders) {
            if (base.id === currentControlledId) continue;
            const d=getDefender(base.id), r=p.routes.find(r=>r.assignment===base.id);
            const delayed=r?fullRoutePosition(r,elapsed/1000-r.lag):null;
            let goal=r?{x:clamp(delayed.x+r.leverage,5,95),y:Math.max(9,delayed.y-4)}:{x:base.id==="FS"?32:70,y:Math.max(10,Math.min(31,...p.routes.filter(r=>base.id==="FS"?r.position.x<50:r.position.x>=50).map(r=>r.position.y-6)))};
            const dist=fullDistance(d,goal), step=Math.min(dist,(r?r.coverSpeed: speedForHelp(p))*dt/1000);
            if(dist>0) defenderPositions[base.id]=interpolatePoint(d,goal,step/dist);
            updateDefenderElementPosition(base.id);
        }
    }
    if (!p.air && elapsed>=p.throwMs) {
        p.air=true; roundLocked=true;
        // Prefer an open receiver, with some randomness so the throw remains unpredictable.
        const openness=r=>Math.min(...defenders.map(d=>fullDistance(getDefender(d.id),r.position)));
        p.target=p.routes.map(r=>({r,score:openness(r)+Math.random()*12})).sort((a,b)=>b.score-a.score)[0].r;
        p.catchPoint=fullRoutePosition(p.target,(p.throwMs+p.flightMs)/1000);
        p.ballPosition={...p.qb};
        setFeedback("BALL OUT — Circle switches; right stick locked!","info");
        flickDetails.textContent="Circle selects nearest projected catch point. Hold Triangle, release in green.";
    }
    const remaining=p.air?p.throwMs+p.flightMs-elapsed:p.throwMs-elapsed;
    coverPhaseLabel.textContent=p.air?"BALL IN AIR — Circle only":"ROUTES LIVE — Right stick switching";
    passTime.textContent=(Math.max(0,remaining)/1000).toFixed(1)+" s";
    passMeterFill.style.width=clamp(remaining/(p.air?p.flightMs:p.throwMs)*100,0,100)+"%";
    if (!p.air) return;
    p.ballPosition=interpolatePoint(p.qb,p.catchPoint,clamp((elapsed-p.throwMs)/p.flightMs,0,1)); fullPlace(p.ball,p.ballPosition);
    if (p.triangleHeld && !p.catchAttempt) {
        const d=getDefender(currentControlledId);
        fullPlace(p.meter,{x:d.x,y:Math.max(5,d.y-6)});
        p.meter.classList.remove("hidden");
        p.meter.querySelector(".full-catch-needle").style.left=clamp((1-remaining/p.flightMs)*100,0,100)+"%";
    }
    if (elapsed < p.throwMs+p.flightMs) return;
    p.meter.classList.add("hidden");
    p.done=true; coverResolved=true; roundLocked=true;
    const nearest=Math.min(...defenders.map(d=>fullDistance(getDefender(d.id),p.catchPoint)));
    const userDistance=fullDistance(getDefender(currentControlledId),p.catchPoint);
    const pick=!!p.catchAttempt && p.catchAttempt.good && p.catchAttempt.id===currentControlledId && userDistance<=COVERAGE_RADIUS;
    const stop=pick || nearest<=COVERAGE_RADIUS;
    attempts++; if(stop){score++;streak++;bestStreak=Math.max(bestStreak,streak);}else streak=0;
    setFeedback(`${pick?"INTERCEPTION":stop?"COVERED":"OPEN COMPLETION"} — ${p.target.name} (${p.target.type}). ${p.catchAttempt?(p.catchAttempt.good?"Good timing":"Early release") : p.triangleHeld?"Late release":"No catch attempt"}; ${p.visited.size}/7 defenders visited; user ${userDistance.toFixed(1)} from catch.`,stop?"good":"bad");
    movementDetails.textContent=p.routes.map(r=>`${r.name}/${r.assignment}: ${fullDistance(getDefender(r.assignment),r.position).toFixed(1)}`).join(" · ");
    updateScoreboard(); playSound(stop?perfectSound:wrongSound);
    if(isDrillFinished()) setPauseAwareTimer("next",finishDrill,2200); else setPauseAwareTimer("next",beginNextRound,2200);
}

function speedForHelp(p) { return p.routes[0].speed * 0.65; }
function fullTriangle(held) {
    const p=fullPlay;
    if (!p || p.done || practicePaused || !p.snapped) return;
    if (p.triangleHeld && !held && p.air && !p.catchAttempt) {
        const remaining=p.start+p.throwMs+p.flightMs-performance.now();
        p.catchAttempt={id:currentControlledId,good:remaining>=0 && remaining<=330};
        movementDetails.textContent=p.catchAttempt.good?"Good release — stay at the catch point!":"Missed timing window.";
        p.meter.classList.add("hidden");
    }
    p.triangleHeld=held;
}

window.addEventListener("wurd:practice-stop", () => {
    ++startSequenceId; gameRunning=false; drillComplete=true; practicePaused=false; roundLocked=true;
    clearAllTimers(); stopAnimationLoop(); clearRouteVisuals(); hideFlickArrow();
    pressedMovementKeys.clear(); leftStickVector={x:0,y:0}; startBtn.disabled=false; startBtn.textContent="Start Practice";
    gameArea.classList.add("hidden");
});

// Load shared controls if the template has not already included them.
if (!window.WurdPracticeControls && !document.querySelector('script[src*="practice_controls.js"]')) {
    const shared = document.createElement("script"); shared.src = "/static/practice_controls.js"; document.head.appendChild(shared);
}
