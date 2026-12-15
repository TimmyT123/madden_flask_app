// VERSION 52: Pre-snap cut depth on L2/R2; post-snap L2 precision lead preserved.
// VERSION 51: Universal D-pad; pre-snap cut depth moved to L3/R3.
// VERSION 50: Persistent pass-meter speed selector; original v48 catch timing restored.
// VERSION 48: 10–15 yd catch starts 3% left; adjustment fades to zero by 20 yd.
// VERSION 47: ≤100 ms short/medium reaction goal; red-start penalty follows displayed reaction reading.
// VERSION 46: ≤90 ms short/medium catch goal, 1-second next rep, sticky top result until next throw.
// VERSION 45: result feedback remains visible for at least 2 seconds between plays.
// VERSION 44: result feedback remains visible at least 4 seconds so reaction statistics can be read.
// VERSION 43: track throw-release to first catch-button press reaction time (short/medium).
// VERSION 42: slightly faster throw meter and short/medium instant catch-input training.
// VERSION 41: clearer, moderate-volume double-pulse warning for late catch-button input.
// VERSION 40: three slowly roaming linebackers 5–10 yards deep; live pass-lane interceptions.
// VERSION 39: 3D throw meter positioned immediately above receiver button symbol.
// VERSION 38: defenders present before snap and 3D throw meter moved to top HUD.
// VERSION 37: selectable perspective 3D field, realistic aerial arcs and underneath defender reads.
// VERSION 36: throw meter ~10% faster; matching lob/touch/bullet hold thresholds
// Short-pass quick-tap timing + 25% hidden short meters + deep pre-hold remain enabled.
// Catch success now requires BOTH: release in the green timing zone AND receiver inside the target.
// Safe-lead guidance has been removed. Route and cut-depth controls are injected by this script.
(() => {
    "use strict";

    // Offense field geometry: show exactly 0-40 yards past the line of scrimmage
    // across the full practice canvas so catch depth is easy to judge.
    const OFFENSE_LOS_Y = 540;
    const OFFENSE_FIELD_TOP_Y = 40;
    const OFFENSE_FIELD_YARDS = 40;
    const OFFENSE_PIXELS_PER_YARD = (OFFENSE_LOS_Y - OFFENSE_FIELD_TOP_Y) / OFFENSE_FIELD_YARDS;
    const OFFENSE_FIELD_LEFT_X = 170;
    const OFFENSE_FIELD_RIGHT_X = 830;
    const OFFENSE_FIELD_CENTER_X = (OFFENSE_FIELD_LEFT_X + OFFENSE_FIELD_RIGHT_X) / 2;
    // Training cue: if no catch button has been pressed by this point in the ball flight,
    // give one light buzz to reinforce getting the catch input down early.
    const CATCH_INPUT_REMINDER_DELAY_MS = 250;
    // Medium throws share the same strict reaction target as short throws.
    const MEDIUM_CATCH_INPUT_MAX_DELAY_MS = 100;
    // Short throws require an almost-immediate catch input after the throw.
    // If the user waits longer than this, the short-pass meter starts in RED.
    const SHORT_CATCH_INPUT_MAX_DELAY_MS = 100;

    const canvas = document.getElementById("practiceCanvas");
    const ctx = canvas.getContext("2d");

    const ui = {
        mode: document.getElementById("modeSelect"),
        difficulty: document.getElementById("difficultySelect"),
        catchMeterMin: document.getElementById("catchMeterMinSelect"),
        reps: document.getElementById("repsSelect"),
        start: document.getElementById("startBtn"),
        reset: document.getElementById("resetBtn"),
        controller: document.getElementById("controllerStatus"),
        instruction: document.getElementById("instructionText"),
        timing: document.getElementById("timingMessage"),
        rep: document.getElementById("repValue"),
        score: document.getElementById("scoreValue"),
        success: document.getElementById("successValue"),
        streak: document.getElementById("streakValue"),
        placement: document.getElementById("placementFeedback"),
        switching: document.getElementById("switchFeedback"),
        movement: document.getElementById("movementFeedback"),
        catching: document.getElementById("catchFeedback")
    };

    const BUTTONS = {
        X: 0,
        CIRCLE: 1,
        SQUARE: 2,
        TRIANGLE: 3,
        L1: 4,
        R1: 5,
        L2: 6,
        CUT_SHORTER: 6,
        CUT_LONGER: 7
    };

    const BUTTON_LABELS = {
        X: "X",
        CIRCLE: "Circle",
        SQUARE: "Square",
        TRIANGLE: "Triangle",
        L1: "L1",
        R1: "R1"
    };

    const BUTTON_SYMBOLS = {
        X: "✕",
        CIRCLE: "○",
        SQUARE: "□",
        TRIANGLE: "△",
        L1: "L1",
        R1: "R1"
    };

    const THROW_BUTTONS = ["X", "SQUARE", "TRIANGLE", "R1"];

    // DualSense PS/Home button in the standard browser Gamepad mapping.
    // Keep this independent of drill length so Infinite practice can always exit.
    const PS_HOME_BUTTON_INDEX = 16;
    const WURD_HOME_URL = "/";
    const PASS_METER_SPEED_STORAGE_KEY = "wurdPassMeterSpeed";
    const PASS_METER_SPEEDS = [1, 1.25, 1.5, 2, 2.5];
    const THROW_METER_DURATION_MS = 700;
    const LOB_MAX_HOLD_MS = 141;
    const TOUCH_MAX_HOLD_MS = 427;
    // Tiny Madden-like hesitation before the catch meter moves on 25+ yard throws.
    // This is intentionally subtle: just enough to remind the user that deep catches hesitate.
    const DEEP_CATCH_METER_PAUSE_MS = 90;
    const CATCH_METER_MIN_STORAGE_KEY = "wurdCatchMeterMinYards";
    const CATCH_TRAINING_STORAGE_KEY = "wurdCatchTrainingMode";
    const ROUTE_TYPE_STORAGE_KEY = "wurdCatchRouteType";
    const ROUTE_CUT_STORAGE_KEY = "wurdCatchRouteCutYards";
    const OFFENSE_ROUTE_TYPES = ["go", "out", "in", "dig", "post", "corner"];

    const DIFFICULTIES = {
        rookie: {
            label: "Rookie",
            ballSpeed: 340,
            routeSpeed: 73,
            steerSpeed: 205,
            catchRadius: 68,
            catchMeterDuration: 870,
            catchSweetStart: 0.52,
            catchSweetEnd: 0.78,
            catchReadyProgress: 0.44,
            switchStart: 0.12,
            switchEnd: 0.80,
            guideStrength: 1,
            resultDelay: 1900
        },
        pro: {
            label: "Pro",
            ballSpeed: 410,
            routeSpeed: 83,
            steerSpeed: 220,
            catchRadius: 55,
            catchMeterDuration: 675,
            catchSweetStart: 0.56,
            catchSweetEnd: 0.76,
            catchReadyProgress: 0.50,
            switchStart: 0.20,
            switchEnd: 0.70,
            guideStrength: 0.78,
            resultDelay: 1700
        },
        allPro: {
            label: "All-Pro",
            ballSpeed: 485,
            routeSpeed: 102,
            steerSpeed: 235,
            catchRadius: 44,
            catchMeterDuration: 565,
            catchSweetStart: 0.59,
            catchSweetEnd: 0.75,
            catchReadyProgress: 0.55,
            switchStart: 0.27,
            switchEnd: 0.62,
            guideStrength: 0.36,
            resultDelay: 1500
        },
        allMadden: {
            label: "All-Madden",
            ballSpeed: 565,
            routeSpeed: 94,
            steerSpeed: 248,
            catchRadius: 36,
            catchMeterDuration: 490,
            catchSweetStart: 0.61,
            catchSweetEnd: 0.74,
            catchReadyProgress: 0.59,
            switchStart: 0.33,
            switchEnd: 0.57,
            guideStrength: 0,
            resultDelay: 1350
        }
    };

    const state = {
        running: false,
        mode: "offense",
        difficultyKey: "pro",
        catchMeterMinYards: 5,
        passMeterSpeed: 1.5,
        catchTrainingMode: "difficult",
        totalReps: 10,
        completedReps: 0,
        successCount: 0,
        streak: 0,
        totalScore: 0,
        reactionTotalMs: 0,
        reactionCount: 0,
        preserveLastResult: false,
        phase: "idle",
        rep: null,
        lastTime: performance.now(),
        nextRepAt: 0,
        previousButtons: [],
        keyboardButtons: new Set(),
        keyboardPressed: new Set(),
        keyboardReleased: new Set(),
        keysDown: new Set(),
        gamepadIndex: null,
        psHomeDown: false,
        flash: null,
        paused: false,
        pauseStartedAt: 0,
        routeType: "out",
        routeCutYards: 10,
        viewMode: "3d",
        passScenario: "mixed"
    };

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    const lerp = (a, b, t) => a + (b - a) * t;
    const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const randomChoice = items => items[Math.floor(Math.random() * items.length)];
    const randomRange = (min, max) => min + Math.random() * (max - min);

    function normalize(x, y) {
        const length = Math.hypot(x, y) || 1;
        return { x: x / length, y: y / length };
    }

    function currentDifficulty() {
        return DIFFICULTIES[state.difficultyKey];
    }

    function isDifficultCatchTraining() {
        return state.catchTrainingMode === "difficult";
    }

    function catchMeterProfile(rep) {
        const difficulty = currentDifficulty();
        return {
            duration: rep?.catchMeterDuration ?? difficulty.catchMeterDuration,
            sweetStart: rep?.catchSweetStart ?? difficulty.catchSweetStart,
            sweetEnd: rep?.catchSweetEnd ?? difficulty.catchSweetEnd
        };
    }

    function createDifficultCatchProfile() {
        // Hard catches are not always simply faster. Keep a small green window
        // and vary meter speed, but let catch DEPTH determine where the meter starts.
        const sweetStart = randomRange(0.55, 0.70);
        const greenWidth = randomRange(0.045, 0.095);
        const sweetEnd = Math.min(0.82, sweetStart + greenWidth);
        const duration = randomRange(680, 1050);
        return { sweetStart, sweetEnd, duration };
    }

    function applyCatchInitiationTiming(rep) {
        if (!isDifficultCatchTraining() || !rep?.ball) return;

        const profile = catchMeterProfile(rep);
        const ballProgress = clamp(rep.ball.progress || 0, 0, 1.08);
        const baseStart = rep.difficultStartProgress ?? rep.catchMeterStartProgress ?? 0;
        let penalty = 0;
        let label = "EARLY / READY";

        // Training approximation from the real-game clips: the later the catch
        // button is first pressed, the farther right the meter begins.
        if (ballProgress <= 0.58) {
            penalty = 0;
            label = "EARLY / READY";
        } else if (ballProgress <= 0.72) {
            penalty = lerp(0.00, 0.045, (ballProgress - 0.58) / 0.14);
            label = "GOOD";
        } else if (ballProgress <= 0.84) {
            penalty = lerp(0.045, 0.11, (ballProgress - 0.72) / 0.12);
            label = "GETTING LATE";
        } else if (ballProgress <= 0.93) {
            penalty = lerp(0.11, 0.22, (ballProgress - 0.84) / 0.09);
            label = "LATE";
        } else {
            penalty = lerp(0.22, 0.38, (ballProgress - 0.93) / 0.15);
            label = "VERY LATE";
        }

        let adjustedStart = baseStart + penalty;
        if (ballProgress >= 0.90) {
            adjustedStart = Math.max(adjustedStart, profile.sweetEnd - 0.015);
        }
        if (ballProgress >= 0.96) {
            adjustedStart = Math.max(adjustedStart, profile.sweetEnd + 0.045);
        }

        rep.catchInitiationBallProgress = ballProgress;
        rep.catchInitiationLabel = label;
        rep.catchMeterStartProgress = clamp(adjustedStart, 0, 1.08);
    }

    function loadOffenseRouteSettings() {
        try {
            const savedRoute = localStorage.getItem(ROUTE_TYPE_STORAGE_KEY);
            if (OFFENSE_ROUTE_TYPES.includes(savedRoute)) {
                state.routeType = savedRoute;
            }

            const savedCut = Number(localStorage.getItem(ROUTE_CUT_STORAGE_KEY));
            if (Number.isFinite(savedCut) && savedCut >= 3 && savedCut <= 40) {
                state.routeCutYards = Math.round(savedCut);
            }
        } catch (error) {
            // Defaults still work if localStorage is unavailable.
        }
    }

    function saveOffenseRouteSettings() {
        try {
            localStorage.setItem(ROUTE_TYPE_STORAGE_KEY, state.routeType);
            localStorage.setItem(ROUTE_CUT_STORAGE_KEY, String(state.routeCutYards));
        } catch (error) {
            // Settings still work for the current session.
        }
    }

    function selectedRouteSettings() {
        return {
            type: OFFENSE_ROUTE_TYPES.includes(state.routeType) ? state.routeType : "out",
            cutYards: clamp(Math.round(Number(state.routeCutYards) || 10), 3, 40)
        };
    }

    function applyPreSnapRouteSettings(rep) {
        if (!rep || rep.kind !== "offense" || rep.snapped) return;

        rep.routeType = state.routeType;
        rep.routeCutYards = state.routeCutYards;
        rep.receiver.routeType = state.routeType;
        rep.receiver.cutYards = state.routeCutYards;
        rep.receiver.cutMade = false;
        rep.receiver.x = rep.receiver.startX;
        rep.receiver.y = rep.receiver.startY;
        rep.receiver.vx = 0;
        rep.receiver.vy = -currentDifficulty().routeSpeed;

        const cutText = state.routeType === "go"
            ? ""
            : ` • cut at ${state.routeCutYards} yds`;

        setInstruction(
            `${state.routeType.toUpperCase()}${cutText}. L1/R1 changes route • L2/R2 changes cut • X hikes.`
        );
    }

    function cyclePreSnapRoute(rep, direction) {
        const currentIndex = Math.max(0, OFFENSE_ROUTE_TYPES.indexOf(state.routeType));
        const nextIndex =
            (currentIndex + direction + OFFENSE_ROUTE_TYPES.length) % OFFENSE_ROUTE_TYPES.length;

        state.routeType = OFFENSE_ROUTE_TYPES[nextIndex];
        applyPreSnapRouteSettings(rep);
        saveOffenseRouteSettings();
        beep(360 + nextIndex * 35, 0.025);
    }

    function changePreSnapCut(rep, delta) {
        if (state.routeType === "go") {
            setTiming("GO route has no cut point.", "warn");
            return;
        }

        const nextCut = clamp(state.routeCutYards + delta, 3, 40);
        if (nextCut === state.routeCutYards) return;

        state.routeCutYards = nextCut;
        applyPreSnapRouteSettings(rep);
        saveOffenseRouteSettings();
        setTiming(`Cut set to ${state.routeCutYards} yards.`, "good");
        beep(470, 0.025);
    }

    function setInstruction(text) {
        ui.instruction.textContent = text;
    }

    function setTiming(text = "", className = "") {
        // Leave the previous red/green result in the top banner until the next pass is released.
        if (state.preserveLastResult) return;
        ui.timing.textContent = text;
        ui.timing.className = `timing-message ${className}`.trim();
    }

    function setFeedback(placement = "—", switching = "—", movement = "—", catching = "—") {
        ui.placement.textContent = placement;
        ui.switching.textContent = switching;
        ui.movement.textContent = movement;
        ui.catching.textContent = catching;
    }

    function updateScoreboard() {
        const repLimit = state.totalReps === Infinity ? "∞" : state.totalReps;
        ui.rep.textContent = `${state.completedReps} / ${repLimit}`;
        ui.score.textContent = Math.round(state.totalScore);
        const successRate = state.completedReps
            ? Math.round((state.successCount / state.completedReps) * 100)
            : 0;
        ui.success.textContent = `${successRate}%`;
        ui.streak.textContent = String(state.streak);
    }

    function resetDrill() {
        state.running = false;
        state.paused = false;
        state.pauseStartedAt = 0;

        if (window.WurdPracticeControls?.isPaused()) {
            window.WurdPracticeControls.setPaused(false);
        }
        state.completedReps = 0;
        state.successCount = 0;
        state.streak = 0;
        state.totalScore = 0;
        state.reactionTotalMs = 0;
        state.reactionCount = 0;
        state.preserveLastResult = false;
        state.phase = "idle";
        state.rep = null;
        state.nextRepAt = 0;
        state.keyboardButtons.clear();
        state.keyboardPressed.clear();
        state.keyboardReleased.clear();
        setInstruction("Connect a controller and press Start Drill.");
        setTiming("");
        setFeedback();
        updateScoreboard();
    }

    function startDrill() {
        state.paused = false;
        state.pauseStartedAt = 0;

        if (window.WurdPracticeControls?.isPaused()) {
            window.WurdPracticeControls.setPaused(false);
        }

        state.mode = ui.mode.value;
        state.viewMode = document.getElementById("practiceViewSelect")?.value || "3d";
        state.passScenario = document.getElementById("passScenarioSelect")?.value || "mixed";
        state.difficultyKey = ui.difficulty.value;
        state.catchMeterMinYards = Number(ui.catchMeterMin?.value ?? 5);
        state.catchTrainingMode = document.getElementById("catchTrainingSelect")?.value || state.catchTrainingMode || "difficult";
        state.totalReps =
            ui.reps.value === "infinite"
                ? Infinity
                : Number(ui.reps.value);
        state.completedReps = 0;
        state.successCount = 0;
        state.streak = 0;
        state.totalScore = 0;
        state.reactionTotalMs = 0;
        state.reactionCount = 0;
        state.preserveLastResult = false;
        state.running = true;
        state.nextRepAt = 0;
        state.keyboardButtons.clear();
        state.keyboardPressed.clear();
        state.keyboardReleased.clear();
        syncCurrentControllerButtons();
        updateScoreboard();
        beginRep();
    }

    function beginRep() {
        if (!state.running) return;

        if (state.completedReps >= state.totalReps) {
            finishDrill();
            return;
        }

        state.phase = "active";
        if (!state.preserveLastResult) setTiming("");
        setFeedback();

        if (state.mode === "offense") {
            state.rep = createOffenseRep();
            const routeName = state.rep.routeType.toUpperCase();
            const cutText = state.rep.routeType === "go" ? "" : ` • cut at ${state.rep.routeCutYards} yds`;
            setInstruction(`${routeName}${cutText}. L1/R1 = route • L2/R2 = cut • X = hike.`);
        } else {
            state.rep = createDefenseRep();
            setInstruction("Read the pass. Press Circle to click on at the right time.");
        }
    }

    function finishDrill() {
        state.running = false;
        state.paused = false;
        state.pauseStartedAt = 0;
        state.phase = "complete";
        state.preserveLastResult = false;

        if (window.WurdPracticeControls?.isPaused()) {
            window.WurdPracticeControls.setPaused(false);
        }
        const rate = state.completedReps
            ? Math.round((state.successCount / state.completedReps) * 100)
            : 0;
        setInstruction(`Drill complete: ${state.successCount}/${state.completedReps} successful (${rate}%).`);
        setTiming("Press Start Drill to run it again.", "good");
    }

    // Place the coverage player before the snap. Keep him fixed through the throw,
    // rather than creating/teleporting a new LB when the football is released.
    function createPreSnapLaneDefender(receiver) {
        const scenario = state.passScenario === "mixed"
            ? randomChoice(["underneath", "underneath", "deep", "cross"])
            : state.passScenario;
        const depth = scenario === "deep" ? 19 : scenario === "cross" ? 9 : 11;
        const cut = receiver.cutYards;
        const toSide = receiver.startX < OFFENSE_FIELD_CENTER_X ? -1 : 1;
        let x = receiver.startX;
        if (receiver.routeType !== "go" && depth > cut) {
            const crossing = ["in", "dig", "post"].includes(receiver.routeType);
            const diagonal = ["post", "corner"].includes(receiver.routeType);
            x += (crossing ? -toSide : toSide) * (depth - cut) * OFFENSE_PIXELS_PER_YARD * (diagonal ? .7 : 1);
        }
        // The defender sits in the anticipated passing lane, not on top of the WR.
        x = clamp(lerp(OFFENSE_FIELD_CENTER_X, x, .58), OFFENSE_FIELD_LEFT_X + 25, OFFENSE_FIELD_RIGHT_X - 25);
        return {
            x, y: OFFENSE_LOS_Y - depth * OFFENSE_PIXELS_PER_YARD,
            radius: 17, scenario,
            reachYards: scenario === "deep" ? 4.6 : scenario === "cross" ? 3.4 : 3.7,
            fraction: .56, checked: false
        };
    }

    // Three balanced linebackers, all between five and ten yards beyond the LOS.
    function createLinebackerZone() {
        return [0, 1, 2].map((i) => {
            const x = OFFENSE_FIELD_LEFT_X + 132 + i * (OFFENSE_FIELD_RIGHT_X - OFFENSE_FIELD_LEFT_X - 264) / 2;
            const depth = 5.8 + i * 1.5;
            return {
                x, baseX: x, y: OFFENSE_LOS_Y - depth * OFFENSE_PIXELS_PER_YARD,
                baseY: OFFENSE_LOS_Y - depth * OFFENSE_PIXELS_PER_YARD,
                phase: i * 1.65, clock: 0, radius: 17, reachYards: 3.5,
                // The LB patrols a small zone instead of following the ball instantly.
                checked: false
            };
        });
    }

    function moveLinebackerZone(rep, dt) {
        if (!rep.linebackers) return;
        rep.linebackers.forEach((lb, i) => {
            lb.clock += dt;
            lb.x = lb.baseX + Math.sin(lb.clock * 0.72 + lb.phase) * 24;
            lb.y = lb.baseY + Math.sin(lb.clock * 0.43 + lb.phase) * 7;
        });
    }

    // Test a ball's actual 3D flight against each defender's reach as it crosses his zone.
    function checkLinebackerInterception(rep, previousProgress) {
        if (!rep.linebackers || !rep.ball) return false;
        const ball = rep.ball;
        const a = clamp(previousProgress, 0, 1);
        const b = clamp(ball.progress, 0, 1);
        for (const lb of rep.linebackers) {
            // Closest flight-path point to this linebacker's current ground location.
            const dx = ball.target.x - ball.start.x;
            const dy = ball.target.y - ball.start.y;
            const lengthSq = dx * dx + dy * dy || 1;
            const closest = clamp(((lb.x - ball.start.x) * dx + (lb.y - ball.start.y) * dy) / lengthSq, a, b);
            const groundX = lerp(ball.start.x, ball.target.x, closest);
            const groundY = lerp(ball.start.y, ball.target.y, closest);
            const gap = Math.hypot(groundX - lb.x, groundY - lb.y);
            const height = Math.sin(Math.PI * closest) * ball.arcHeight / OFFENSE_PIXELS_PER_YARD;
            if (gap < 24 && height < lb.reachYards && closest > 0.02) {
                rep.resultReason = `Intercepted by LB — ${rep.passType.toUpperCase()} crossed his zone too low`;
                rep.catchAttempted = true;
                finishRep(false);
                return true;
            }
        }
        return false;
    }

    function createOffenseRep() {
        const route = selectedRouteSettings();
        const receiverX = randomRange(350, 650);
        const receiver = {
            x: receiverX,
            y: OFFENSE_LOS_Y,
            startX: receiverX,
            startY: OFFENSE_LOS_Y,
            vx: 0,
            vy: -currentDifficulty().routeSpeed,
            radius: 18,
            routeType: route.type,
            cutYards: route.cutYards,
            cutMade: false
        };

        const leverage = randomChoice(["left", "right"]);
        const coverageRoll = Math.random();
        const coveragePosition = isDifficultCatchTraining()
            ? (coverageRoll < 0.60 ? "tight" : coverageRoll < 0.80 ? "front" : "behind")
            : randomChoice(["front", "behind", "tight"]);
        const difficultProfile = isDifficultCatchTraining() ? createDifficultCatchProfile() : null;

        // Catch decision is based on where the defender is relative to the WR:
        // front/underneath = secure it with X,
        // trailing/behind = catch and run with Square,
        // tight/contested = attack the ball with Triangle.
        const catchType =
            coveragePosition === "front"
                ? { button: "X", name: "Possession" }
                : coveragePosition === "behind"
                    ? { button: "SQUARE", name: "RAC" }
                    : { button: "TRIANGLE", name: "Aggressive" };

        const coverageOffset = coveragePosition === "tight" ? 25 : 40;
        const verticalOffset =
            coveragePosition === "front"
                ? -34
                : coveragePosition === "behind"
                    ? 34
                    : 0;

        const defender = {
            x: receiver.x + (leverage === "left" ? -coverageOffset : coverageOffset),
            y: clamp(receiver.y + verticalOffset, OFFENSE_FIELD_TOP_Y, OFFENSE_LOS_Y),
            vx: receiver.vx,
            vy: receiver.vy,
            radius: 18
        };

        return {
            kind: "offense",
            routeType: route.type,
            routeCutYards: route.cutYards,
            leverage,
            coveragePosition,
            qb: { x: OFFENSE_FIELD_CENTER_X, y: 578 },
            receiver,
            defender,
            ball: null,
            underneath: createPreSnapLaneDefender(receiver),
            linebackers: createLinebackerZone(),
            throwButton: randomChoice(THROW_BUTTONS),
            catchType,
            catchTrainingMode: state.catchTrainingMode,
            catchMeterDuration: difficultProfile?.duration ?? null,
            catchSweetStart: difficultProfile?.sweetStart ?? null,
            catchSweetEnd: difficultProfile?.sweetEnd ?? null,
            difficultStartProgress: null,
            catchInitiationBallProgress: null,
            catchInitiationLabel: null,
            catchInputReminderBuzzed: false,
            catchDecisionCorrect: null,
            passMeterSpeed: state.passMeterSpeed,
            throwHolding: false,
            throwHeldAt: null,
            throwHoldMs: 0,
            throwReleasedAt: null,
            catchReactionMs: null,
            precisionLeadActive: false,
            precisionLeadX: 0,
            precisionLeadY: 0,
            defenderSidePick: false,
            defenderSidePickReason: "",
            passType: "lob",
            thrown: false,
            switched: false,
            catchAttempted: false,
            catchHolding: false,
            catchHeldAt: null,
            catchHoldMs: 0,
            catchButtonHeld: null,
            catchPreHeld: false,
            catchPreHeldAt: null,
            catchMeterStarted: false,
            catchMeterStartedAt: null,
            catchMeterLocked: false,
            catchMeterEnabled: true,
            catchMeterStartProgress: 0,
            catchDepthYards: 0,
            throwDistanceYards: 0,
            shortMeterHidden: false,
            success: false,
            placementPoints: 0,
            catchTimingPoints: 0,
            movementPoints: 0,
            catchPoints: 0,
            switchedAt: null,
            catchAttemptAt: null,
            resultReason: "",
            startedAt: performance.now(),
            snapped: false,
            snappedAt: null
        };
    }

    function createDefenseRep() {
        const targetX = randomRange(350, 650);
        const receiver = {
            x: targetX + randomRange(-75, 75),
            y: 445,
            vx: 0,
            vy: -currentDifficulty().routeSpeed * 0.92,
            radius: 18
        };

        const catchPoint = {
            x: targetX,
            y: randomRange(165, 245)
        };

        const defenders = [
            { x: receiver.x - 115, y: receiver.y - 20, vx: 24, vy: -54, radius: 18, selected: false },
            { x: receiver.x + 105, y: receiver.y + 12, vx: -20, vy: -58, radius: 18, selected: false },
            { x: receiver.x + randomRange(-25, 25), y: receiver.y - 95, vx: 0, vy: -45, radius: 18, selected: false }
        ];

        const bestIndex = Math.floor(randomRange(0, defenders.length));
        defenders[bestIndex].x = catchPoint.x + randomRange(-52, 52);
        defenders[bestIndex].y = catchPoint.y + randomRange(95, 145);
        defenders[bestIndex].vx = (catchPoint.x - defenders[bestIndex].x) * 0.16;
        defenders[bestIndex].vy = -72;

        const ballStart = { x: OFFENSE_FIELD_CENTER_X, y: 555 };
        const dist = Math.hypot(catchPoint.x - ballStart.x, catchPoint.y - ballStart.y);
        const duration = dist / currentDifficulty().ballSpeed;

        return {
            kind: "defense",
            qb: ballStart,
            receiver,
            defenders,
            bestIndex,
            selectedIndex: null,
            catchPoint,
            ball: {
                start: { ...ballStart },
                target: { ...catchPoint },
                x: ballStart.x,
                y: ballStart.y,
                progress: 0,
                duration,
                elapsed: 0,
                arcHeight: 72
            },
            switched: false,
            pickAttempted: false,
            success: false,
            switchPoints: 0,
            movementPoints: 0,
            catchPoints: 0,
            switchedAt: null,
            resultReason: "",
            startedAt: performance.now()
        };
    }

    function getInput() {
        let axisX = 0;
        let axisY = 0;
        const pressed = new Set();
        const released = new Set();
        const down = new Set();

        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        let pad = null;

        if (state.gamepadIndex !== null && pads[state.gamepadIndex]) {
            pad = pads[state.gamepadIndex];
        } else {
            pad = Array.from(pads).find(Boolean) || null;
            state.gamepadIndex = pad ? pad.index : null;
        }

        if (pad) {
            ui.controller.textContent = `Controller connected: ${pad.id.split("(")[0].trim()}`;
            ui.controller.className = "controller-status connected";

            axisX = Math.abs(pad.axes[0] || 0) > 0.14 ? pad.axes[0] : 0;
            axisY = Math.abs(pad.axes[1] || 0) > 0.14 ? pad.axes[1] : 0;

            pad.buttons.forEach((button, index) => {
                const wasPressed = Boolean(state.previousButtons[index]);

                if (button.pressed) {
                    down.add(index);
                }
                if (button.pressed && !wasPressed) {
                    pressed.add(index);
                }
                if (!button.pressed && wasPressed) {
                    released.add(index);
                }
            });

            state.previousButtons = pad.buttons.map(button => button.pressed);
        } else {
            ui.controller.textContent = "Controller not detected";
            ui.controller.className = "controller-status disconnected";
            state.previousButtons = [];
        }

        if (state.keysDown.has("KeyA")) axisX -= 1;
        if (state.keysDown.has("KeyD")) axisX += 1;
        if (state.keysDown.has("KeyW")) axisY -= 1;
        if (state.keysDown.has("KeyS")) axisY += 1;

        for (const button of state.keyboardPressed) {
            pressed.add(button);
        }
        for (const button of state.keyboardReleased) {
            released.add(button);
        }
        for (const button of state.keyboardButtons) {
            down.add(button);
        }
        state.keyboardPressed.clear();
        state.keyboardReleased.clear();

        return {
            axisX: clamp(axisX, -1, 1),
            axisY: clamp(axisY, -1, 1),
            pressed,
            released,
            down
        };
    }

    function checkPsHomeButton() {
        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        let pad = null;

        if (state.gamepadIndex !== null && pads[state.gamepadIndex]) {
            pad = pads[state.gamepadIndex];
        } else {
            pad = Array.from(pads).find(Boolean) || null;
            state.gamepadIndex = pad ? pad.index : null;
        }

        if (!pad) {
            state.psHomeDown = false;
            return false;
        }

        const homePressed = Boolean(pad.buttons[PS_HOME_BUTTON_INDEX]?.pressed);

        if (homePressed && !state.psHomeDown) {
            state.psHomeDown = true;
            window.location.assign(WURD_HOME_URL);
            return true;
        }

        state.psHomeDown = homePressed;
        return false;
    }

    function syncCurrentControllerButtons() {
        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        let pad = null;

        if (state.gamepadIndex !== null && pads[state.gamepadIndex]) {
            pad = pads[state.gamepadIndex];
        } else {
            pad = Array.from(pads).find(Boolean) || null;
            state.gamepadIndex = pad ? pad.index : null;
        }

        state.previousButtons = pad
            ? pad.buttons.map(button => Boolean(button?.pressed))
            : [];
    }

    function keyboardButtonForCode(code) {
        if (code === "Digit1") return BUTTONS.X;
        if (code === "Digit2") return BUTTONS.CIRCLE;
        if (code === "Digit3") return BUTTONS.SQUARE;
        if (code === "Digit4") return BUTTONS.TRIANGLE;
        if (code === "Digit5") return BUTTONS.L1;
        if (code === "Digit6") return BUTTONS.R1;
        return null;
    }

    function pressed(input, name) {
        return input.pressed.has(BUTTONS[name]);
    }

    function released(input, name) {
        return input.released.has(BUTTONS[name]);
    }

    function update(dt, now) {
        if (state.paused) {
            draw();
            return;
        }

        const input = getInput();

        if (!state.running || !state.rep) {
            draw();
            return;
        }

        // Keep watching the offensive catch button even after the play itself
        // has ended. This lets the meter freeze when the user releases the
        // button after a missed catch / result transition.
        if (
            state.rep.kind === "offense" &&
            state.rep.catchMeterStarted &&
            !state.rep.catchMeterLocked &&
            state.rep.catchButtonHeld
        ) {
            const heldButtonIndex = BUTTONS[state.rep.catchButtonHeld];
            const releaseEdge = released(input, state.rep.catchButtonHeld);
            const noLongerDown = !input.down.has(heldButtonIndex);

            if (releaseEdge || noLongerDown) {
                stopOffenseCatchMeter(state.rep, now);
            }
        }

        if (state.phase === "result") {
            if (now >= state.nextRepAt) {
                beginRep();
            }
            draw();
            return;
        }

        if (state.rep.kind === "offense") {
            updateOffense(dt, input, now);
        } else {
            updateDefense(dt, input);
        }

        draw();
    }

    function updateOffense(dt, input, now) {
        const rep = state.rep;
        const difficulty = currentDifficulty();

        if (!rep.thrown) {
            // Pre-snap route editor remains on the controller.
            if (!rep.snapped) {
                if (pressed(input, "L1")) {
                    cyclePreSnapRoute(rep, -1);
                }

                if (pressed(input, "R1")) {
                    cyclePreSnapRoute(rep, 1);
                }

                if (pressed(input, "CUT_SHORTER")) {
                    changePreSnapCut(rep, -1);
                }

                if (pressed(input, "CUT_LONGER")) {
                    changePreSnapCut(rep, 1);
                }

                if (pressed(input, "X")) {
                    rep.snapped = true;
                    rep.snappedAt = now;
                    setInstruction(
                        `${rep.routeType.toUpperCase()} route. Move QB with left stick. Hold ${BUTTON_LABELS[rep.throwButton]} for the throw meter, then release to throw.`
                    );
                    setTiming("Ball hiked.", "good");
                    beep(420, 0.04);
                }
                return;
            }

            // Receiver and defender run automatically after the snap.
            moveOffenseRoute(rep, dt);
            moveCoverageDefender(rep);
            moveLinebackerZone(rep, dt);

            const l2Held = input.down.has(BUTTONS.L2);

            // Normally the left stick moves the QB. While L2 is held during the
            // throw, the same stick becomes precision lead input instead.
            if (!(rep.throwHolding && l2Held)) {
                rep.qb.x = clamp(
                    rep.qb.x + input.axisX * difficulty.steerSpeed * dt,
                    OFFENSE_FIELD_LEFT_X + 20,
                    OFFENSE_FIELD_RIGHT_X - 20
                );
                rep.qb.y = clamp(
                    rep.qb.y + input.axisY * difficulty.steerSpeed * dt,
                    OFFENSE_LOS_Y + 10,
                    canvas.height - 18
                );
            }

            // Manual throw meter: press/hold the receiver button, then release.
            if (pressed(input, rep.throwButton)) {
                rep.throwHolding = true;
                rep.throwHeldAt = now;
                rep.throwHoldMs = 0;
                rep.precisionLeadActive = l2Held;
                rep.precisionLeadX = l2Held ? input.axisX : 0;
                rep.precisionLeadY = l2Held ? input.axisY : 0;

                setTiming(
                    l2Held
                        ? `L2 precision lead: use left stick while holding ${BUTTON_LABELS[rep.throwButton]}, then release to throw.`
                        : `Hold ${BUTTON_LABELS[rep.throwButton]} for throw power, then release.`,
                    "good"
                );
            }

            if (rep.throwHolding && rep.throwHeldAt !== null) {
                rep.throwHoldMs = Math.max(0, now - rep.throwHeldAt);

                if (l2Held) {
                    rep.precisionLeadActive = true;
                    rep.precisionLeadX = input.axisX;
                    rep.precisionLeadY = input.axisY;
                }
            }

            if (rep.throwHolding && released(input, rep.throwButton)) {
                rep.throwHoldMs = Math.max(0, now - (rep.throwHeldAt || now));
                rep.throwHolding = false;
                throwOffensePassToReceiver(rep);
                return;
            }

            for (const name of THROW_BUTTONS) {
                if (name !== rep.throwButton && pressed(input, name)) {
                    setTiming(`Wrong receiver button. Use ${BUTTON_LABELS[rep.throwButton]}.`, "bad");
                    vibrate(80, 0.35);
                }
            }

            return;
        }

        const previousBallProgress = rep.ball.progress;
        updateBall(rep.ball, dt);
        moveLinebackerZone(rep, dt);
        if (state.viewMode === "3d" && checkLinebackerInterception(rep, previousBallProgress)) return;
        // Real passing lane read: bullet is fast and flat; touch clears linebackers;
        // lob gains height but gives the secondary more time to react.
        if (rep.underneath?.scenario === "deep" && !rep.underneath.checked && rep.ball.progress >= rep.underneath.fraction) {
            rep.underneath.checked = true;
            const at = rep.underneath.fraction;
            const groundX = lerp(rep.ball.start.x, rep.ball.target.x, at);
            const groundY = lerp(rep.ball.start.y, rep.ball.target.y, at);
            const ballHeightYards = Math.sin(Math.PI * at) * rep.ball.arcHeight / OFFENSE_PIXELS_PER_YARD;
            const defenderGap = Math.hypot(groundX - rep.underneath.x, groundY - rep.underneath.y);
            if (defenderGap <= 21 && ballHeightYards <= rep.underneath.reachYards) {
                rep.resultReason = `Intercepted by underneath defender — ${rep.passType.toUpperCase()} was too low (${ballHeightYards.toFixed(1)} yd arc)`;
                rep.catchAttempted = true;
                finishRep(false);
                return;
            }
        }

        // Catch-input training cue. Give the user a short, fixed grace period
        // after the throw instead of using a percentage of flight time. This keeps
        // the cue fair on short and long throws. If a catch button is already
        // pressed/held on this frame, suppress the warning before it can fire.
        const catchButtons = ["X", "SQUARE", "TRIANGLE"];
        const catchInputNow = catchButtons.some(buttonName =>
            pressed(input, buttonName) || input.down.has(BUTTONS[buttonName])
        );

        if (catchInputNow) {
            rep.catchInputReminderBuzzed = true;
        }

        if (
            !rep.catchInputReminderBuzzed &&
            !rep.catchMeterStarted &&
            !rep.catchPreHeld &&
            !rep.catchAttempted &&
            rep.ball &&
            rep.ball.elapsed * 1000 >= (
                isShortTapCatch(rep)
                    ? SHORT_CATCH_INPUT_MAX_DELAY_MS
                    : isMediumCatch(rep)
                        ? MEDIUM_CATCH_INPUT_MAX_DELAY_MS
                        : CATCH_INPUT_REMINDER_DELAY_MS
            )
        ) {
            rep.catchInputReminderBuzzed = true;
            setTiming(
                isShortTapCatch(rep) ? "SHORT: press catch immediately after the throw!"
                    : isMediumCatch(rep) ? "MEDIUM: press catch right after releasing the throw!"
                    : "Catch button — get it down early.",
                "warn"
            );
            lateCatchWarningChirp();
        }

        // A precision throw led to the defender's leverage side is intercepted
        // as soon as the pass reaches the catch point.
        if (rep.defenderSidePick && rep.ball.progress >= 1.0 && !rep.catchAttempted) {
            rep.catchAttempted = true;
            rep.catchPoints = 0;
            rep.catchTimingPoints = 0;
            rep.movementPoints = 0;
            rep.resultReason = rep.defenderSidePickReason || "Picked off";
            finishRep(false);
            return;
        }

        // The receiver remains automatic after the throw.
        // We intentionally do not practice receiver steering here.
        moveOffenseRoute(rep, dt);
        moveCoverageDefender(rep);

        // On 25+ yard throws, an early catch-button hold can arm the catch before
        // the visible meter starts. Activate it only once the ball reaches catch range.
        if (
            rep.catchPreHeld &&
            rep.ball &&
            rep.ball.progress >= deepCatchActivationProgress(rep)
        ) {
            activatePreHeldCatchMeter(rep, now);
        }

        // Madden 27 catch meter behavior:
        // PRESS a catch button to START the meter.
        // HOLD the button while the meter moves.
        // RELEASE that same button to FREEZE/STOP the meter.
        if (!rep.catchMeterStarted && !rep.catchAttempted && !rep.catchPreHeld) {
            for (const buttonName of catchButtons) {
                if (pressed(input, buttonName)) {
                    if (
                        isDeepPreHoldCatch(rep) &&
                        rep.ball &&
                        rep.ball.progress < deepCatchActivationProgress(rep)
                    ) {
                        recordCatchReaction(rep, now);
                        rep.catchPreHeld = true;
                        rep.catchPreHeldAt = rep.ball.progress;
                        rep.catchButtonHeld = buttonName;
                        rep.catchHolding = true;
                        rep.catchHeldAt = now;
                        rep.catchHoldMs = 0;
                        rep.catchInitiationBallProgress = rep.ball.progress;
                        rep.catchInitiationLabel = 'PRE-HOLD / READY';

                        setTiming(
                            `Deep throw: ${BUTTON_LABELS[buttonName]} armed early. Keep holding — meter will start when the ball enters catch range.`,
                            'good'
                        );
                        vibrate(18, 0.10);
                    } else {
                        startOffenseCatchMeter(rep, buttonName, now);
                    }
                    break;
                }
            }
        }

        if (rep.catchPreHeld && rep.catchButtonHeld) {
            const preHeldIndex = BUTTONS[rep.catchButtonHeld];
            const releaseEdge = released(input, rep.catchButtonHeld);
            const noLongerDown = !input.down.has(preHeldIndex);

            if (releaseEdge || noLongerDown) {
                rep.catchPreHeld = false;
                rep.catchHolding = false;
                rep.catchHeldAt = null;
                rep.catchButtonHeld = null;
                rep.catchInitiationLabel = null;
                setTiming('Deep catch arm canceled — keep holding until the meter activates.', 'warn');
            }
        }

        if (
            rep.catchMeterStarted &&
            !rep.catchMeterLocked &&
            rep.catchMeterStartedAt !== null
        ) {
            rep.catchHoldMs = Math.max(0, now - rep.catchMeterStartedAt);
        }

        if (
            rep.catchMeterStarted &&
            !rep.catchMeterLocked &&
            rep.catchButtonHeld
        ) {
            const heldButtonIndex = BUTTONS[rep.catchButtonHeld];
            const releaseEdge = released(input, rep.catchButtonHeld);
            const noLongerDown = !input.down.has(heldButtonIndex);

            // Normally releaseEdge catches the exact transition. noLongerDown
            // is a safety net for browsers/controllers that occasionally miss
            // that one-frame release transition.
            if (releaseEdge || noLongerDown) {
                stopOffenseCatchMeter(rep, now);
            }
        }

        // Once the meter has been frozen by RELEASE, let the play continue.
        // The eventual catch can still succeed or fail independently.
        if (rep.catchMeterLocked && !rep.catchAttempted && rep.ball.progress >= 1.0) {
            finishOffenseCatch(rep, rep.catchButtonHeld);
            return;
        }

        if (rep.ball.progress >= 1.08 && !rep.catchAttempted) {
            if (rep.catchMeterStarted && !rep.catchMeterLocked) {
                rep.resultReason = "Catch button held too long";
            } else if (!rep.catchMeterStarted) {
                rep.resultReason = "No catch input";
            } else {
                rep.resultReason = "Catch attempt did not reach the ball";
            }
            finishRep(false);
        }
    }

    function getPassProfile(holdMs, difficulty, speed = 1) {
        holdMs *= speed;
        const baseSpeed = difficulty.ballSpeed;

        if (holdMs < LOB_MAX_HOLD_MS) {
            return {
                type: "lob",
                durationFactor: 1.22,
                arcHeight: 108,
                timingText: "Lob pass — run under it."
            };
        }

        if (holdMs < TOUCH_MAX_HOLD_MS) {
            return {
                type: "touch",
                durationFactor: 1.0,
                arcHeight: 78,
                timingText: "Touch pass — get ready to catch."
            };
        }

        return {
            type: "bullet",
            durationFactor: 0.78,
            arcHeight: 40,
            timingText: "Bullet pass — react quickly."
        };
    }

    function projectReceiverAtArrival(rep, durationSeconds) {
        const sim = {
            x: rep.receiver.x,
            y: rep.receiver.y,
            startX: rep.receiver.startX,
            startY: rep.receiver.startY,
            vx: rep.receiver.vx,
            vy: rep.receiver.vy,
            routeType: rep.receiver.routeType,
            cutYards: rep.receiver.cutYards,
            cutMade: rep.receiver.cutMade
        };

        const speed = currentDifficulty().routeSpeed;
        let remaining = Math.max(0, durationSeconds);
        const step = 1 / 120;

        while (remaining > 0) {
            const dt = Math.min(step, remaining);
            const depthYards = (sim.startY - sim.y) / OFFENSE_PIXELS_PER_YARD;

            if (!sim.cutMade && sim.routeType !== "go" && depthYards >= sim.cutYards) {
                sim.cutMade = true;

                const towardSideline = sim.startX < OFFENSE_FIELD_CENTER_X ? -1 : 1;
                const towardMiddle = -towardSideline;

                if (sim.routeType === "out") {
                    sim.vx = towardSideline * speed;
                    sim.vy = 0;
                } else if (sim.routeType === "in" || sim.routeType === "dig") {
                    sim.vx = towardMiddle * speed;
                    sim.vy = 0;
                } else if (sim.routeType === "post") {
                    sim.vx = towardMiddle * speed * 0.72;
                    sim.vy = -speed * 0.70;
                } else if (sim.routeType === "corner") {
                    sim.vx = towardSideline * speed * 0.72;
                    sim.vy = -speed * 0.70;
                }
            }

            sim.x = clamp(sim.x + sim.vx * dt, OFFENSE_FIELD_LEFT_X, OFFENSE_FIELD_RIGHT_X);
            sim.y = clamp(sim.y + sim.vy * dt, OFFENSE_FIELD_TOP_Y, OFFENSE_LOS_Y);
            remaining -= dt;
        }

        return { x: sim.x, y: sim.y };
    }

    function throwOffensePassToReceiver(rep) {
        if (rep.thrown) return;

        rep.thrown = true;
        state.preserveLastResult = false; // Next throw replaces the persistent prior result.
        rep.throwReleasedAt = performance.now();

        const profile = getPassProfile(rep.throwHoldMs, currentDifficulty(), rep.passMeterSpeed);
        rep.passType = profile.type;

        // The user controls throw power/type with the throw meter, but does not aim.
        // The football automatically targets the projected receiver location.
        const roughDist = distance(rep.qb, rep.receiver);
        let passDuration = Math.max(
            0.30,
            (roughDist / currentDifficulty().ballSpeed) * profile.durationFactor
        );

        let projectedCatchPoint = projectReceiverAtArrival(rep, passDuration);
        const refinedDist = distance(rep.qb, projectedCatchPoint);
        passDuration = Math.max(
            0.30,
            (refinedDist / currentDifficulty().ballSpeed) * profile.durationFactor
        );
        projectedCatchPoint = projectReceiverAtArrival(rep, passDuration);

        // L2 precision lead: while the throw meter is being held, left-stick
        // input offsets the otherwise automatic receiver target.
        // Keep precision placement tight to the receiver. This is a small
        // adjustment, not free-aiming.
        const LEAD_PIXELS = 24;
        const leadX = rep.precisionLeadActive ? rep.precisionLeadX * LEAD_PIXELS : 0;
        const leadY = rep.precisionLeadActive ? rep.precisionLeadY * LEAD_PIXELS : 0;

        const passTarget = {
            x: clamp(projectedCatchPoint.x + leadX, OFFENSE_FIELD_LEFT_X, OFFENSE_FIELD_RIGHT_X),
            y: clamp(projectedCatchPoint.y + leadY, OFFENSE_FIELD_TOP_Y, OFFENSE_LOS_Y)
        };

        // Defender leverage is locked to one side of the receiver.
        // If an L2 precision throw is deliberately led toward that side,
        // treat it as a defensive interception.
        const defenderSide = rep.leverage === "left" ? -1 : 1;
        const leadSide = Math.abs(leadX) >= 5 ? Math.sign(leadX) : 0;
        rep.defenderSidePick =
            rep.precisionLeadActive &&
            leadSide !== 0 &&
            leadSide === defenderSide;

        rep.defenderSidePickReason = rep.defenderSidePick
            ? `Picked off — L2 lead was thrown toward the defender on the ${rep.leverage}`
            : "";

        rep.placementPoints = 40;

        // Check the actual flight path against the defender who was already there.
        // Closest-point fraction allows lead throws to miss the defender naturally.
        const laneDefender = rep.underneath;
        if (laneDefender) {
            const dx = passTarget.x - rep.qb.x;
            const dy = passTarget.y - rep.qb.y;
            const lengthSquared = dx * dx + dy * dy || 1;
            laneDefender.fraction = clamp(
                ((laneDefender.x - rep.qb.x) * dx + (laneDefender.y - rep.qb.y) * dy) / lengthSquared,
                0.05, 0.98
            );
            laneDefender.checked = false;
            rep.scenario = laneDefender.scenario;
        }

        rep.ball = {
            start: { ...rep.qb },
            target: { ...passTarget },
            x: rep.qb.x,
            y: rep.qb.y,
            progress: 0,
            duration: passDuration,
            elapsed: 0,
            arcHeight: profile.arcHeight
        };

        // Keep route/catch depth relative to the line of scrimmage for field/route logic.
        rep.catchDepthYards = clamp(
            (OFFENSE_LOS_Y - rep.ball.target.y) / OFFENSE_PIXELS_PER_YARD,
            0,
            OFFENSE_FIELD_YARDS
        );

        // Madden catch-meter distance is modeled from the QB's ACTUAL throw position
        // to the catch point, not from the line of scrimmage to the receiver.
        // This means QB dropback and lateral movement can make the catch-meter
        // behave like a longer pass even when the receiver is shallow past the LOS.
        rep.throwDistanceYards = distance(rep.ball.start, rep.ball.target) / OFFENSE_PIXELS_PER_YARD;

        // Short throws always use quick-tap timing, but only about 25% hide
        // the visual meter. The other 75% show the meter normally.
        rep.shortMeterHidden = false;

        rep.catchMeterEnabled = isDifficultCatchTraining()
            ? true
            : rep.throwDistanceYards >= state.catchMeterMinYards;
        rep.catchMeterStartProgress = getCatchMeterStartProgress(
            rep.throwDistanceYards,
            currentDifficulty(),
            isDifficultCatchTraining() ? rep.catchSweetStart : null
        );
        rep.difficultStartProgress = rep.catchMeterStartProgress;
        rep.catchPreHeld = false;
        rep.catchPreHeldAt = null;

        rep.switched = false;

        const coverageRead =
            rep.coveragePosition === "front"
                ? "Defender in front"
                : rep.coveragePosition === "behind"
                    ? "Defender behind"
                    : "Defender tight";

        if (rep.throwDistanceYards < 10) {
            setInstruction(
                `${coverageRead}. SHORT PASS: QUICK-TAP X / Square / Triangle IMMEDIATELY after the throw.`
            );
        } else if (isMediumCatch(rep)) {
            setInstruction(`${coverageRead}. MEDIUM PASS: press X / Square / Triangle IMMEDIATELY after throwing, hold, then release in GREEN.`);
        } else if (isDifficultCatchTraining()) {
            setInstruction(`${coverageRead}. READ THE DEFENDER, choose X / Square / Triangle, then release in the SMALL GREEN window.`);
        } else if (!rep.catchMeterEnabled) {
            setInstruction(
                `${coverageRead}: ${BUTTON_LABELS[rep.catchType.button]} = ${rep.catchType.name}. No catch meter at ${rep.throwDistanceYards.toFixed(1)} throw yds.`
            );
        } else {
            setInstruction(
                `${coverageRead}: ${BUTTON_LABELS[rep.catchType.button]} = ${rep.catchType.name}. Release in GREEN.`
            );
        }

        setTiming(
            rep.defenderSidePick
                ? `${profile.timingText} Dangerous lead — defender has inside position.`
                : rep.precisionLeadActive
                    ? `${profile.timingText} L2 precision lead applied.`
                    : `${profile.timingText} Pass aimed automatically at receiver.`,
            rep.defenderSidePick ? "bad" : "good"
        );
        beep(520, 0.05);
    }

    function getCatchMeterStartProgress(throwDistanceYards, difficulty, sweetStartOverride = null) {
        const sweetStart = Number.isFinite(sweetStartOverride)
            ? sweetStartOverride
            : difficulty.catchSweetStart;

        // WURD catch-meter throw-distance model (QB to catch point):
        //   0-9 yds   = starts just LEFT of green; quick tap should land in green
        //   10-14     = 25% of the available pre-green meter used
        //   15-19     = 50%
        //   20-24     = 75%
        //   25+       = 100% / far-left start / full meter
        //
        // The 25-yard mark is also where deep throws may allow the user to PRE-HOLD
        // the catch button. On those throws, the button can be held early and the
        // moving meter does not begin until the ball is close enough to the catch point.
        const justBeforeGreen = Math.max(0, sweetStart - 0.025);

        if (throwDistanceYards < 10) {
            return justBeforeGreen;
        }

        const band = Math.floor((throwDistanceYards - 10) / 5) + 1;
        const fullMeterFraction = clamp(band / 5.5, 0.20, .70);
        const originalStart = lerp(justBeforeGreen, 0, fullMeterFraction);

        // Version 48 calibration: give 10–15 yard throws a small, 3%-of-meter
        // head start to the LEFT, gradually tapering the shift to zero by 20 yd.
        // Preserve meter speed, green-window width, and the existing ≤100 ms
        // catch-press reaction requirement.
        const leftShift = throwDistanceYards < 15
            ? 0.03
            : throwDistanceYards < 20
                ? 0.03 * (20 - throwDistanceYards) / 5
                : 0;
        return Math.max(0, originalStart - leftShift);
    }

    function isShortTapCatch(rep) {
        return Boolean(rep && rep.throwDistanceYards < 10);
    }

    function isMediumCatch(rep) {
        return Boolean(rep && rep.throwDistanceYards >= 10 && rep.throwDistanceYards < 25);
    }

    function isDeepPreHoldCatch(rep) {
        return Boolean(rep && rep.throwDistanceYards >= 25);
    }

    function deepCatchActivationProgress(rep) {
        // Training approximation from observed Madden behavior:
        // once the throw is 25+ yards, an early catch-button hold can arm the catch
        // and the visible meter begins later when the ball enters catch range.
        // Longer throws wait slightly longer before activating.
        const throwDistance = clamp(rep?.throwDistanceYards || 25, 25, 40);
        return lerp(0.20, 0.30, (throwDistance - 25) / 15);
    }

    function activatePreHeldCatchMeter(rep, now) {
        if (
            !rep ||
            !rep.catchPreHeld ||
            rep.catchMeterStarted ||
            rep.catchMeterLocked ||
            !rep.catchButtonHeld
        ) {
            return;
        }

        rep.catchInitiationBallProgress = rep.catchPreHeldAt ?? rep.ball?.progress ?? 0;
        rep.catchInitiationLabel = 'PRE-HOLD / READY';
        rep.catchMeterStartProgress = rep.difficultStartProgress ?? rep.catchMeterStartProgress ?? 0;

        rep.catchMeterStarted = true;
        rep.catchMeterStartedAt = now;
        rep.catchHolding = true;
        rep.catchHeldAt = now;
        rep.catchHoldMs = 0;
        rep.catchPreHeld = false;

        const profile = catchMeterProfile(rep);
        const startProgress = rep.catchMeterStartProgress || 0;
        const startsGreen = startProgress >= profile.sweetStart && startProgress <= profile.sweetEnd;

        setTiming(
            startsGreen
                ? `Deep catch armed — meter activated GREEN. Release ${BUTTON_LABELS[rep.catchButtonHeld]} NOW.`
                : `Deep catch armed — meter activated. Hold ${BUTTON_LABELS[rep.catchButtonHeld]} and release in green.`,
            'good'
        );
        vibrate(28, 0.14);
    }

    function currentCatchMeterProgress(rep, now = performance.now()) {
        if (!rep.catchMeterStarted) return rep.catchMeterStartProgress || 0;

        const profile = catchMeterProfile(rep);
        const heldMs =
            !rep.catchMeterLocked && rep.catchMeterStartedAt !== null
                ? Math.max(0, now - rep.catchMeterStartedAt)
                : rep.catchHoldMs;

        // On deep throws, briefly hold the marker at its starting position before
        // it begins moving. This is a tiny visual cue, not a major timing advantage.
        const meterPauseMs = isDeepPreHoldCatch(rep) ? DEEP_CATCH_METER_PAUSE_MS : 0;
        const movingMs = Math.max(0, heldMs - meterPauseMs);

        return clamp(
            (rep.catchMeterStartProgress || 0) + movingMs / profile.duration,
            0,
            1.25
        );
    }

    function recordCatchReaction(rep, now) {
        if (!rep || rep.catchReactionMs !== null || rep.throwReleasedAt === null) return;
        // Focus on short (<10 yd) and medium (10–24.9 yd) QB-to-target throws.
        if (rep.throwDistanceYards >= 25) return;
        rep.catchReactionMs = Math.max(0, Math.round(now - rep.throwReleasedAt));
        state.reactionTotalMs += rep.catchReactionMs;
        state.reactionCount += 1;
    }

    function reactionFeedback(rep) {
        if (rep.kind !== "offense" || rep.throwDistanceYards >= 25) return "";
        if (rep.catchReactionMs === null) return " | Reaction: no input";
        const goal = isShortTapCatch(rep) ? SHORT_CATCH_INPUT_MAX_DELAY_MS : MEDIUM_CATCH_INPUT_MAX_DELAY_MS;
        const avg = Math.round(state.reactionTotalMs / Math.max(1, state.reactionCount));
        return ` | Reaction: ${rep.catchReactionMs} ms (${rep.catchReactionMs <= goal ? "ON TIME" : "LATE"}; goal ≤${goal} ms) | Avg: ${avg} ms`;
    }

    function startOffenseCatchMeter(rep, buttonName, now) {
        if (
            rep.catchAttempted ||
            rep.catchMeterStarted ||
            rep.catchMeterLocked ||
            !rep.ball
        ) {
            return;
        }

        recordCatchReaction(rep, now);

        // Grade WHEN the user commits to the catch.
        // Short throws are intentionally strict: the catch button must come almost
        // immediately after the throw. If it comes after the short-pass grace window,
        // force the meter to begin in RED.
        if (
            rep.ball &&
            ((isShortTapCatch(rep) && rep.catchReactionMs > SHORT_CATCH_INPUT_MAX_DELAY_MS) ||
             (isMediumCatch(rep) && rep.catchReactionMs > MEDIUM_CATCH_INPUT_MAX_DELAY_MS))
        ) {
            const profile = catchMeterProfile(rep);
            rep.catchInitiationBallProgress = rep.ball.progress;
            rep.catchInitiationLabel = "VERY LATE";
            rep.catchMeterStartProgress = Math.min(1.08, profile.sweetEnd + 0.045);
        } else {
            applyCatchInitiationTiming(rep);
        }

        rep.catchMeterStarted = true;
        rep.catchMeterStartedAt = now;
        rep.catchHolding = true;
        rep.catchHeldAt = now;
        rep.catchHoldMs = 0;
        rep.catchButtonHeld = buttonName;
        // Below the selected minimum distance, Madden does not display
        // timing-based catching. The catch type still matters, but there is no meter.
        if (!rep.catchMeterEnabled) {
            rep.catchMeterLocked = true;
            rep.catchHolding = false;
            rep.catchTimingPoints = 25;
            setTiming(
                buttonName === rep.catchType.button
                    ? `No catch meter at this depth — ${BUTTON_LABELS[buttonName]} registered.`
                    : `Wrong catch type — use ${BUTTON_LABELS[rep.catchType.button]} for ${rep.catchType.name}.`,
                buttonName === rep.catchType.button ? "good" : "bad"
            );
            return;
        }

        const startProgress = rep.catchMeterStartProgress || 0;
        const profile = catchMeterProfile(rep);
        const startsGreen =
            startProgress >= profile.sweetStart &&
            startProgress <= profile.sweetEnd;

        if (isShortTapCatch(rep)) {
            const alreadyRed = startProgress > profile.sweetEnd;
            setTiming(
                alreadyRed
                    ? `SHORT PASS: catch input started too late — timing is already RED.`
                    : `SHORT PASS: quick-tap ${BUTTON_LABELS[buttonName]} and release in green.`,
                alreadyRed ? "bad" : "good"
            );
        } else if (isMediumCatch(rep) && startProgress > profile.sweetEnd) {
            setTiming("MEDIUM PASS: catch button pressed too late — meter started RED.", "bad");
        } else if (isDifficultCatchTraining()) {
            const initiation = rep.catchInitiationLabel || "GOOD";
            const alreadyRed = startProgress > profile.sweetEnd;
            const message = alreadyRed
                ? "VERY LATE catch input — meter started RED. Press the catch type earlier while the ball is approaching."
                : startsGreen
                    ? `${initiation} initiation — meter opened GREEN. Release ${BUTTON_LABELS[buttonName]} NOW.`
                    : `${initiation} initiation — hold ${BUTTON_LABELS[buttonName]} and release in the small green.`;
            setTiming(message, alreadyRed ? "bad" : (initiation === "LATE" || initiation === "VERY LATE" ? "warn" : "good"));
        } else {
            setTiming(
                startsGreen
                    ? `Catch meter opened GREEN — release ${BUTTON_LABELS[buttonName]} NOW.`
                    : `Catch meter started — release ${BUTTON_LABELS[buttonName]} in the green.`,
                "good"
            );
        }

        vibrate(28, 0.14);
    }

    function stopOffenseCatchMeter(rep, now) {
        if (
            rep.catchMeterLocked ||
            !rep.catchMeterStarted ||
            rep.catchMeterStartedAt === null
        ) {
            return;
        }

        // Freeze the meter at the exact instant the held catch button is released.
        rep.catchHoldMs = Math.max(0, now - rep.catchMeterStartedAt);
        rep.catchMeterLocked = true;
        rep.catchHolding = false;
        rep.catchHeldAt = null;

        rep.catchTimingPoints = scoreCatchRelease(
            currentCatchMeterProgress(rep, now),
            currentDifficulty(),
            rep
        );

        if (isShortTapCatch(rep)) {
            const releaseProgress = currentCatchMeterProgress(rep, now);
            const profile = catchMeterProfile(rep);
            const hiddenText = "";
            if (releaseProgress >= profile.sweetStart && releaseProgress <= profile.sweetEnd) {
                setTiming(`SHORT PASS: good quick tap — timing landed GREEN${hiddenText}.`, "good");
            } else if (releaseProgress > profile.sweetEnd) {
                setTiming(`SHORT PASS: held too long — timing went past GREEN into RED${hiddenText}.`, "bad");
            } else {
                setTiming(`SHORT PASS: tap was a little too quick — release slightly later${hiddenText}.`, "warn");
            }
        } else if (rep.catchTimingPoints >= 22) {
            setTiming("Catch meter stopped: GREEN.", "good");
        } else if (rep.catchTimingPoints >= 15) {
            setTiming("Catch meter stopped near green.", "warn");
        } else {
            setTiming("Catch meter stopped outside the green.", "bad");
        }

        vibrate(38, 0.20);
    }

    function scoreCatchRelease(ratio, difficulty, rep = null) {
        ratio = clamp(ratio, 0, 1.25);
        const profile = rep ? catchMeterProfile(rep) : {
            sweetStart: difficulty.catchSweetStart,
            sweetEnd: difficulty.catchSweetEnd
        };

        if (ratio >= profile.sweetStart && ratio <= profile.sweetEnd) {
            const middle = (profile.sweetStart + profile.sweetEnd) / 2;
            const half = (profile.sweetEnd - profile.sweetStart) / 2;
            const quality = 1 - Math.abs(ratio - middle) / Math.max(half, 0.01);
            return Math.round(22 + clamp(quality, 0, 1) * 3);
        }

        if (ratio < profile.sweetStart) {
            const quality = ratio / Math.max(profile.sweetStart, 0.01);
            return Math.round(clamp(quality, 0, 1) * 18);
        }

        const lateSpan = Math.max(1 - profile.sweetEnd, 0.01);
        const quality = 1 - (ratio - profile.sweetEnd) / lateSpan;
        return Math.round(clamp(quality, 0, 1) * 18);
    }

    function finishOffenseCatch(rep, buttonName) {
        if (rep.catchAttempted || !rep.ball) return;

        rep.catchAttempted = true;
        rep.catchAttemptAt = rep.ball.progress;

        const releaseProgress = currentCatchMeterProgress(rep);
        const correctCatch = buttonName === rep.catchType.button;
        rep.catchDecisionCorrect = correctCatch;
        const profile = catchMeterProfile(rep);

        const inGreen = !rep.catchMeterEnabled || (
            releaseProgress >= profile.sweetStart &&
            releaseProgress <= profile.sweetEnd
        );

        // Offense now has three requirements:
        // 1) automatic pass must be catchable,
        // 2) use the requested catch type, and
        // 3) if the meter is enabled, release inside GREEN.
        rep.movementPoints = 0;
        rep.catchPoints = correctCatch ? 20 : 0;
        const success = correctCatch && inGreen;

        const initiationText = isDifficultCatchTraining() && rep.catchInitiationLabel
            ? ` • initiation: ${rep.catchInitiationLabel}`
            : "";
        const shortTapText = isShortTapCatch(rep)
            ? ` • quick tap: ${Math.round(rep.catchHoldMs)} ms`
            : "";

        if (!correctCatch && inGreen) {
            rep.resultReason = `GREEN timing, but wrong catch type — use ${BUTTON_LABELS[rep.catchType.button]} for ${rep.catchType.name}${initiationText}${shortTapText}`;
        } else if (!correctCatch) {
            rep.resultReason = `Wrong catch type AND missed timing — use ${BUTTON_LABELS[rep.catchType.button]} for ${rep.catchType.name}${initiationText}${shortTapText}`;
        } else if (!inGreen) {
            rep.resultReason = `Correct ${rep.catchType.name} choice, but meter stopped outside GREEN${initiationText}${shortTapText}`;
        } else {
            rep.resultReason = `${rep.catchType.name}: correct catch decision + GREEN timing${initiationText}${shortTapText}`;
        }

        finishRep(success);
    }

    function updateDefense(dt, input) {
        const rep = state.rep;
        const difficulty = currentDifficulty();

        updateBall(rep.ball, dt);
        moveAutoRoute(rep.receiver, dt);

        rep.defenders.forEach((defender, index) => {
            if (rep.switched && rep.selectedIndex === index) {
                defender.x = clamp(defender.x + input.axisX * difficulty.steerSpeed * dt, 35, 965);
                defender.y = clamp(defender.y + input.axisY * difficulty.steerSpeed * dt, 45, 530);
            } else {
                defender.x += defender.vx * dt;
                defender.y += defender.vy * dt;
            }
        });

        if (!rep.switched && pressed(input, "CIRCLE")) {
            handleDefenseSwitch(rep);
        }

        if (pressed(input, "TRIANGLE")) {
            attemptInterception(rep);
        }

        if (rep.ball.progress >= 1.06 && !rep.pickAttempted) {
            rep.resultReason = rep.switched ? "No interception attempt" : "No click-on";
            finishRep(false);
        }
    }

    function handleDefenseSwitch(rep) {
        const difficulty = currentDifficulty();
        const p = rep.ball.progress;

        rep.switched = true;
        rep.switchedAt = p;
        rep.switchPoints = scoreSwitchTiming(p, difficulty);

        if (p < difficulty.switchStart) {
            rep.selectedIndex = (rep.bestIndex + 1) % rep.defenders.length;
            setTiming("Too early—you switched to the wrong defender.", "bad");
        } else {
            rep.selectedIndex = rep.bestIndex;
            if (p <= difficulty.switchEnd) {
                setTiming("Good click-on. Drive toward the passing lane.", "good");
            } else {
                setTiming("Late click-on—move immediately.", "warn");
            }
        }

        rep.defenders.forEach((defender, index) => {
            defender.selected = index === rep.selectedIndex;
        });

        setInstruction("Steer into the passing lane and press Triangle at the ball.");
        vibrate(48, 0.24);
    }

    function attemptInterception(rep) {
        if (rep.pickAttempted) return;

        if (!rep.switched || rep.selectedIndex === null) {
            setTiming("Press Circle to click on before using Triangle.", "bad");
            return;
        }

        const selected = rep.defenders[rep.selectedIndex];
        const ballDistance = distance(selected, rep.ball);
        const catchRadius = currentDifficulty().catchRadius;

        if (ballDistance > catchRadius) {
            if (rep.ball.progress < 0.72) {
                setTiming("Triangle too early.", "warn");
            } else {
                setTiming("You are outside the interception window.", "bad");
            }
            return;
        }

        rep.pickAttempted = true;
        rep.movementPoints = Math.round(clamp(1 - ballDistance / catchRadius, 0, 1) * 35);
        rep.catchPoints = 40;

        const correctDefender = rep.selectedIndex === rep.bestIndex;
        const success =
            correctDefender &&
            rep.switchPoints >= 8 &&
            rep.movementPoints >= 9;

        rep.resultReason = success ? "User interception" : "Reached the ball, but the angle was poor";
        finishRep(success);
    }

    function scoreSwitchTiming(progress, difficulty) {
        if (progress < difficulty.switchStart) {
            return Math.round(clamp(progress / difficulty.switchStart, 0, 1) * 8);
        }

        if (progress <= difficulty.switchEnd) {
            const middle = (difficulty.switchStart + difficulty.switchEnd) / 2;
            const halfWindow = (difficulty.switchEnd - difficulty.switchStart) / 2;
            const quality = 1 - Math.abs(progress - middle) / Math.max(halfWindow, 0.01);
            return Math.round(18 + clamp(quality, 0, 1) * 7);
        }

        return Math.round(clamp(1 - (progress - difficulty.switchEnd) / 0.38, 0, 1) * 17);
    }

    function switchTimingLabel(points) {
        if (points >= 22) return "Perfect click-on timing.";
        if (points >= 18) return "Good click-on timing.";
        if (points >= 10) return "Usable, but click on sooner.";
        return "Click-on timing was poor.";
    }

    function finishRep(success) {
        if (state.phase === "result") return;

        state.phase = "result";
        state.completedReps += 1;

        const rep = state.rep;
        const repScore = rep.kind === "offense"
            ? rep.catchTimingPoints + rep.catchPoints
            : rep.switchPoints + rep.movementPoints + rep.catchPoints;

        state.totalScore += repScore;

        if (success) {
            state.successCount += 1;
            state.streak += 1;
            setTiming(`${rep.resultReason} — ${repScore} points${reactionFeedback(rep)}`, "good");
            setInstruction("Successful rep.");
            beep(760, 0.09);
            vibrate(95, 0.5);
        } else {
            state.streak = 0;
            setTiming(`${rep.resultReason} — ${repScore} points${reactionFeedback(rep)}`, "bad");
            setInstruction("Review the feedback, then the next rep will begin.");
            beep(185, 0.12);
            vibrate(150, 0.6);
        }

        if (rep.kind === "offense") {
            setFeedback(
                "Auto pass",
                feedbackCatchTiming(rep.catchTimingPoints),
                "Auto route",
                feedbackCatch(rep.catchPoints)
            );
        } else {
            setFeedback(
                "Defense",
                feedbackSwitch(rep.switchPoints),
                feedbackMovement(rep.movementPoints, true),
                feedbackCatch(rep.catchPoints, true)
            );
        }

        updateScoreboard();
        state.preserveLastResult = true;
        state.nextRepAt = performance.now() + 1000;
    }

    function feedbackPlacement(points) {
        if (points >= 34) return "Excellent";
        if (points >= 25) return "Good";
        if (points >= 16) return "Catchable";
        return "Too close to coverage";
    }

    function feedbackCatchTiming(points) {
        if (points >= 22) return "Perfect";
        if (points >= 15) return "Good";
        if (points >= 8) return "Marginal";
        return "Missed";
    }

    function feedbackSwitch(points) {
        if (points >= 22) return "Perfect";
        if (points >= 18) return "Good";
        if (points >= 10) return "Late / early";
        return "Poor";
    }

    function feedbackMovement(points, defense = false) {
        const max = defense ? 35 : 15;
        const ratio = points / max;
        if (ratio >= 0.72) return "Strong angle";
        if (ratio >= 0.38) return "Usable";
        if (points > 0) return "Needs adjustment";
        return "No control";
    }

    function feedbackCatch(points, defense = false) {
        const max = defense ? 40 : 20;
        const ratio = points / max;
        if (ratio >= 0.95) return defense ? "Interception" : "Correct catch";
        if (ratio >= 0.45) return "Wrong catch type";
        return "Missed";
    }

    function moveOffenseRoute(rep, dt) {
        const receiver = rep.receiver;
        const speed = currentDifficulty().routeSpeed;
        const depthYards = (receiver.startY - receiver.y) / OFFENSE_PIXELS_PER_YARD;

        if (!receiver.cutMade && receiver.routeType !== "go" && depthYards >= receiver.cutYards) {
            receiver.cutMade = true;

            const towardSideline = receiver.startX < OFFENSE_FIELD_CENTER_X ? -1 : 1;
            const towardMiddle = -towardSideline;

            if (receiver.routeType === "out") {
                receiver.vx = towardSideline * speed;
                receiver.vy = 0;
            } else if (receiver.routeType === "in" || receiver.routeType === "dig") {
                receiver.vx = towardMiddle * speed;
                receiver.vy = 0;
            } else if (receiver.routeType === "post") {
                receiver.vx = towardMiddle * speed * 0.72;
                receiver.vy = -speed * 0.70;
            } else if (receiver.routeType === "corner") {
                receiver.vx = towardSideline * speed * 0.72;
                receiver.vy = -speed * 0.70;
            }
        }

        receiver.x = clamp(receiver.x + receiver.vx * dt, OFFENSE_FIELD_LEFT_X, OFFENSE_FIELD_RIGHT_X);
        receiver.y = clamp(receiver.y + receiver.vy * dt, OFFENSE_FIELD_TOP_Y, OFFENSE_LOS_Y);
    }

    function moveAutoRoute(player, dt) {
        player.x = clamp(player.x + player.vx * dt, OFFENSE_FIELD_LEFT_X, OFFENSE_FIELD_RIGHT_X);
        player.y = clamp(player.y + player.vy * dt, OFFENSE_FIELD_TOP_Y, OFFENSE_LOS_Y);
    }

    function moveCoverageDefender(rep) {
        const side = rep.leverage === "left" ? -1 : 1;

        const coverageOffset = rep.coveragePosition === "tight" ? 25 : 40;
        const verticalOffset =
            rep.coveragePosition === "front"
                ? -34
                : rep.coveragePosition === "behind"
                    ? 34
                    : 0;

        // Keep the chosen coverage relationship visible for the entire route.
        // "Front" means the DB is downfield/underneath the catch point.
        // "Behind" means the DB is trailing the WR.
        // "Tight" means the DB is essentially on the WR's hip.
        rep.defender.vx = rep.receiver.vx;
        rep.defender.vy = rep.receiver.vy;
        rep.defender.x = clamp(
            rep.receiver.x + side * coverageOffset,
            OFFENSE_FIELD_LEFT_X,
            OFFENSE_FIELD_RIGHT_X
        );
        rep.defender.y = clamp(
            rep.receiver.y + verticalOffset,
            OFFENSE_FIELD_TOP_Y,
            OFFENSE_LOS_Y
        );
    }

    function updateBall(ball, dt) {
        ball.elapsed += dt;
        ball.progress = ball.elapsed / ball.duration;
        const t = clamp(ball.progress, 0, 1);
        ball.x = lerp(ball.start.x, ball.target.x, t);
        ball.y = lerp(ball.start.y, ball.target.y, t) - Math.sin(Math.PI * t) * (ball.arcHeight || 72);
    }

    function draw() {
        if (state.viewMode === "3d") {
            drawPerspectiveScene();
            return;
        }
        drawField();

        if (!state.rep) {
            drawCenterMessage("User Catch & Pick Practice", "Press Start Drill");
            return;
        }

        if (state.rep.kind === "offense") {
            drawOffense(state.rep);
        } else {
            drawDefense(state.rep);
        }
    }

    // Perspective renderer: 3D world projected onto the existing 2D canvas.
    // The play/route/meter logic stays shared with the original 2D game.
    function project3D(x, y, heightYards = 0) {
        const depth = clamp((OFFENSE_LOS_Y - y) / OFFENSE_PIXELS_PER_YARD, -5, 42);
        const t = (depth + 5) / 47;
        const horizon = canvas.height * 0.16;
        const nearY = canvas.height * 0.91;
        const sy = nearY - (nearY - horizon) * (1 - Math.pow(1 - t, 1.75));
        const width = lerp(canvas.width * 0.86, canvas.width * 0.23, t);
        const sx = canvas.width / 2 + ((x - OFFENSE_FIELD_CENTER_X) / 330) * (width / 2);
        const scale = lerp(1.32, 0.34, t);
        return { x: sx, y: sy - heightYards * 16 * scale, groundY: sy, scale, width };
    }

    function draw3DPlayer(player, color, label, selected = false) {
        if (!player) return;
        const p = project3D(player.x, player.y);
        const r = Math.max(5, 17 * p.scale);
        ctx.save();
        ctx.fillStyle = "rgba(0,0,0,.38)";
        ctx.beginPath(); ctx.ellipse(p.x, p.groundY + 3, r * 1.05, r * .28, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = color;
        ctx.fillRect(p.x - r * .42, p.y - r * 1.7, r * .84, r * 1.45);
        ctx.beginPath(); ctx.arc(p.x, p.y - r * 1.78, r * .53, 0, Math.PI * 2); ctx.fill();
        if (selected) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(p.x,p.y-r*.6,r*1.6,0,Math.PI*2);ctx.stroke(); }
        ctx.font = `bold ${Math.max(10, Math.round(12*p.scale))}px Arial`;
        ctx.textAlign = "center"; ctx.fillStyle = "#fff";
        ctx.fillText(label,p.x,p.y-r*2.65);
        ctx.restore();
    }

    function draw3DBall(ball) {
        if (!ball) return;
        const t = clamp(ball.progress,0,1);
        const gx = lerp(ball.start.x,ball.target.x,t);
        const gy = lerp(ball.start.y,ball.target.y,t);
        const height = Math.sin(Math.PI*t)*ball.arcHeight/OFFENSE_PIXELS_PER_YARD;
        const p = project3D(gx,gy,height);
        const shadow = project3D(gx,gy);
        ctx.save();
        ctx.fillStyle = "rgba(0,0,0,.33)";ctx.beginPath();ctx.ellipse(shadow.x,shadow.y,8*shadow.scale,3*shadow.scale,0,0,Math.PI*2);ctx.fill();
        ctx.translate(p.x,p.y);ctx.rotate(-.35);
        ctx.fillStyle="#a96733";ctx.strokeStyle="#fff1d2";ctx.lineWidth=1.8;
        ctx.beginPath();ctx.ellipse(0,0,Math.max(5,10*p.scale),Math.max(3,6*p.scale),0,0,Math.PI*2);ctx.fill();ctx.stroke();
        ctx.restore();
    }

    function draw3DRoute(rep) {
        if (!rep || rep.kind !== "offense") return;
        const r = rep.receiver;
        const points = [project3D(r.startX,r.startY)];
        const cutY = r.startY-r.cutYards*OFFENSE_PIXELS_PER_YARD;
        if (r.routeType === "go") points.push(project3D(r.startX,OFFENSE_FIELD_TOP_Y));
        else {
            points.push(project3D(r.startX,cutY));
            const side = r.startX < OFFENSE_FIELD_CENTER_X ? -1 : 1;
            const dir = ["out","corner"].includes(r.routeType) ? side : -side;
            points.push(project3D(clamp(r.startX+dir*185,OFFENSE_FIELD_LEFT_X,OFFENSE_FIELD_RIGHT_X),
                ["post","corner"].includes(r.routeType) ? cutY-155: cutY));
        }
        ctx.save();ctx.strokeStyle="#ffd166";ctx.lineWidth=3;ctx.setLineDash([9,7]);ctx.beginPath();
        points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.stroke();ctx.setLineDash([]);ctx.restore();
    }

    function draw3DField() {
        const w=canvas.width,h=canvas.height;
        ctx.clearRect(0,0,w,h);
        const sky=ctx.createLinearGradient(0,0,0,h);
        sky.addColorStop(0,"#101f35");sky.addColorStop(.25,"#233f59");sky.addColorStop(1,"#152d27");
        ctx.fillStyle=sky;ctx.fillRect(0,0,w,h);
        // Field trapezoid, near at the bottom, far at the horizon.
        const corners=[project3D(OFFENSE_FIELD_LEFT_X,OFFENSE_LOS_Y+62),project3D(OFFENSE_FIELD_RIGHT_X,OFFENSE_LOS_Y+62),project3D(OFFENSE_FIELD_RIGHT_X,OFFENSE_FIELD_TOP_Y),project3D(OFFENSE_FIELD_LEFT_X,OFFENSE_FIELD_TOP_Y)];
        ctx.fillStyle="#225d3c";ctx.strokeStyle="#c3e4d3";ctx.lineWidth=3;
        ctx.beginPath();corners.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.fill();ctx.stroke();
        for(let yd=0;yd<=40;yd+=5){
            const y=OFFENSE_LOS_Y-yd*OFFENSE_PIXELS_PER_YARD;
            const a=project3D(OFFENSE_FIELD_LEFT_X,y),b=project3D(OFFENSE_FIELD_RIGHT_X,y);
            ctx.strokeStyle=yd===0?"#ffd166":yd%10===0?"rgba(255,255,255,.6)":"rgba(255,255,255,.27)";
            ctx.lineWidth=yd===0?3:1.5;ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
            ctx.font=`bold ${Math.max(10,Math.round(12*a.scale))}px Arial`;ctx.textAlign="center";ctx.fillStyle="#fff";
            ctx.fillText(yd===0?"LOS":String(yd),a.x-19,a.y+4);
        }
        ctx.fillStyle="rgba(7,15,25,.75)";ctx.fillRect(10,10,265,55);
        ctx.font="bold 19px Arial";ctx.fillStyle="#e8f3ff";ctx.textAlign="left";ctx.fillText("3D • FIELD VIEW",22,34);
        ctx.font="12px Arial";ctx.fillText("Near = QB  •  Far = downfield",22,53);
    }

    function drawPerspectiveScene() {
        draw3DField();
        const rep=state.rep;
        if(!rep){ drawCenterMessage("3D User Catch & Pick","Press Start Drill");return; }
        if(rep.kind==="offense"){
            if(!rep.snapped)draw3DRoute(rep);
            if (rep.underneath?.scenario === "deep") draw3DPlayer(rep.underneath,"#ffb347","S");
            (rep.linebackers || []).forEach((lb) => draw3DPlayer(lb,"#f97316","LB"));
            draw3DPlayer(rep.defender,"#ff6171","DB");
            draw3DPlayer(rep.receiver,"#55a8ff",BUTTON_SYMBOLS[rep.throwButton],rep.switched);
            draw3DPlayer(rep.qb,"#e3e8f3","QB");
            draw3DBall(rep.ball);
            if(!rep.snapped)drawPreSnapRoutePanel(rep);
            // The original 2D meter functions draw HUD elements. Position them
            // near the projected receiver but don't mutate physics positions.
            const oldX=rep.receiver.x,oldY=rep.receiver.y;
            const sp=project3D(oldX,oldY);
            rep.receiver.x=sp.x;rep.receiver.y=sp.y;
            // Receiver button text sits at sp.y - r*2.65; keep the entire
            // throw-meter HUD (including its lower PASS label) above it.
            rep.throwMeter3DY = sp.y - Math.max(5, 17 * sp.scale) * 2.65 - 44;
            drawThrowMeter(rep);
            delete rep.throwMeter3DY;
            if(rep.thrown){
                if(rep.catchType.button && !isDifficultCatchTraining())drawCatchPrompt(rep.receiver,rep.catchType.button);
                if(rep.catchMeterStarted && !(isShortTapCatch(rep)&&rep.shortMeterHidden))drawCatchMeter(rep);
            }
            rep.receiver.x=oldX;rep.receiver.y=oldY;
            drawMiniLegend("3D • QB near / routes downfield",rep.thrown?
                `PASS: ${rep.passType.toUpperCase()} • X=possession  □=RAC  △=aggressive`:
                "Tap=lob  •  Hold briefly=touch  •  Hold longer=bullet");
        } else {
            draw3DPlayer(rep.receiver,"#55a8ff","WR");
            rep.defenders.forEach((d,i)=>draw3DPlayer(d,i===rep.bestIndex&&currentDifficulty().guideStrength>.7?"#ffd166":"#ff6171","DB",d.selected));
            draw3DPlayer(rep.qb,"#e3e8f3","QB");draw3DBall(rep.ball);
            if(rep.switched&&rep.selectedIndex!==null){
                const d=rep.defenders[rep.selectedIndex];const pt=project3D(d.x,d.y);
                ctx.fillStyle="#fff";ctx.textAlign="center";ctx.font="bold 14px Arial";ctx.fillText("△ PICK",pt.x,pt.y-38);
            }
            drawMiniLegend("Circle = click on","Triangle = intercept");
        }
    }

    function drawField() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
        gradient.addColorStop(0, "#173f26");
        gradient.addColorStop(1, "#0d2b1a");
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.fillStyle = "rgba(255,255,255,0.025)";
        for (let x = 0; x < canvas.width; x += 100) {
            ctx.fillRect(x, 0, 50, canvas.height);
        }

        ctx.strokeStyle = "rgba(255,255,255,0.28)";
        ctx.lineWidth = 2;
        ctx.font = "bold 16px Arial";
        ctx.textAlign = "left";

        // Narrow playable field so routes and reads are easier to see.
        ctx.strokeStyle = "rgba(255,255,255,0.48)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(OFFENSE_FIELD_LEFT_X, OFFENSE_FIELD_TOP_Y);
        ctx.lineTo(OFFENSE_FIELD_LEFT_X, OFFENSE_LOS_Y);
        ctx.moveTo(OFFENSE_FIELD_RIGHT_X, OFFENSE_FIELD_TOP_Y);
        ctx.lineTo(OFFENSE_FIELD_RIGHT_X, OFFENSE_LOS_Y);
        ctx.stroke();

        // 0-40 yards stretched over the full vertical practice area.
        // Madden's catch-meter starting behavior changes in roughly 5-yard
        // bands, so show every 5 yards. Ten-yard lines are slightly stronger.
        for (let yards = 0; yards <= OFFENSE_FIELD_YARDS; yards += 5) {
            const y = OFFENSE_LOS_Y - yards * OFFENSE_PIXELS_PER_YARD;
            const isTenYardLine = yards % 10 === 0;

            ctx.strokeStyle = yards === 0
                ? "rgba(255, 209, 102, 0.95)"
                : isTenYardLine
                    ? "rgba(255,255,255,0.36)"
                    : "rgba(255,255,255,0.20)";
            ctx.lineWidth = yards === 0 ? 4 : isTenYardLine ? 2 : 1;

            ctx.beginPath();
            ctx.moveTo(OFFENSE_FIELD_LEFT_X, y);
            ctx.lineTo(OFFENSE_FIELD_RIGHT_X, y);
            ctx.stroke();

            ctx.fillStyle = yards === 0
                ? "rgba(255, 209, 102, 0.95)"
                : isTenYardLine
                    ? "rgba(255,255,255,0.70)"
                    : "rgba(255,255,255,0.48)";
            const label = yards === 0 ? "LOS" : `${yards}`;
            ctx.font = yards === 0
                ? "bold 17px Arial"
                : isTenYardLine
                    ? "bold 16px Arial"
                    : "14px Arial";
            ctx.fillText(label, 45, y - 6);
            ctx.fillText(label, 925, y - 6);
        }

        ctx.font = "bold 16px Arial";
        ctx.lineWidth = 2;

        ctx.strokeStyle = "rgba(255, 209, 102, 0.9)";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(OFFENSE_FIELD_LEFT_X, OFFENSE_LOS_Y);
        ctx.lineTo(OFFENSE_FIELD_RIGHT_X, OFFENSE_LOS_Y);
        ctx.stroke();

        ctx.strokeStyle = "rgba(255,255,255,0.22)";
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 9]);
        for (let x = 210; x <= 790; x += 145) {
            ctx.beginPath();
            ctx.moveTo(x, OFFENSE_FIELD_TOP_Y - 15);
            ctx.lineTo(x, OFFENSE_LOS_Y + 35);
            ctx.stroke();
        }
        ctx.setLineDash([]);
    }

    function drawOffense(rep) {
        if (!rep.thrown) {
            if (!rep.snapped) {
                drawRoutePreview(rep);
                drawPreSnapRoutePanel(rep);
            }
        }

        drawPlayer(rep.defender, "#f55c69", "D", false);
        drawPlayer(
            rep.receiver,
            "#5ca8ff",
            BUTTON_SYMBOLS[rep.throwButton],
            rep.switched
        );
        drawThrowMeter(rep);
        drawPlayer(rep.qb, "#d7dde8", "QB", false);

        if (rep.ball) {
            drawBall(rep.ball);
        }

        if (rep.thrown) {
            if (rep.catchType.button && !isDifficultCatchTraining()) {
                drawCatchPrompt(rep.receiver, rep.catchType.button);
            }
            if (rep.catchMeterStarted && !(isShortTapCatch(rep) && rep.shortMeterHidden)) {
                drawCatchMeter(rep);
            }
        }

        drawMiniLegend(
            "Receiver runs automatically",
            rep.thrown
                ? (isDifficultCatchTraining()
                    ? "READ COVERAGE • X=possession • □=RAC • △=aggressive"
                    : `${BUTTON_SYMBOLS[rep.catchType.button]} = ${rep.catchType.name} • front=X • behind=□ • tight=△`)
                : "Left stick = QB movement • L2 + stick = tight lead • defender side = PICK"
        );
    }

    function drawDefense(rep) {
        drawPlayer(rep.receiver, "#5ca8ff", "WR", false);

        rep.defenders.forEach((defender, index) => {
            const isBest = index === rep.bestIndex && currentDifficulty().guideStrength > 0.7;
            drawPlayer(
                defender,
                isBest ? "#ffd166" : "#f55c69",
                "DB",
                defender.selected
            );
        });

        drawPlayer(rep.qb, "#d7dde8", "QB", false);
        drawBall(rep.ball);

        if (rep.switched && rep.selectedIndex !== null) {
            drawCatchPrompt(rep.defenders[rep.selectedIndex], "TRIANGLE");
        }

        drawMiniLegend("Circle = click on", "Triangle = intercept");
    }

    function drawRoutePreview(rep) {
        const r = rep.receiver;
        const cutY = r.startY - r.cutYards * OFFENSE_PIXELS_PER_YARD;
        const towardSideline = r.startX < OFFENSE_FIELD_CENTER_X ? -1 : 1;
        const towardMiddle = -towardSideline;

        ctx.save();
        ctx.strokeStyle = "rgba(92,168,255,.72)";
        ctx.lineWidth = 4;
        ctx.setLineDash([9, 8]);
        ctx.beginPath();
        ctx.moveTo(r.startX, r.startY);

        if (r.routeType === "go") {
            ctx.lineTo(r.startX, OFFENSE_FIELD_TOP_Y + 10);
        } else {
            ctx.lineTo(r.startX, cutY);
            let endX = r.startX;
            let endY = cutY;
            if (r.routeType === "out") {
                endX += towardSideline * 180;
            } else if (r.routeType === "in" || r.routeType === "dig") {
                endX += towardMiddle * 180;
            } else if (r.routeType === "post") {
                endX += towardMiddle * 150;
                endY -= 150;
            } else if (r.routeType === "corner") {
                endX += towardSideline * 150;
                endY -= 150;
            }
            ctx.lineTo(clamp(endX, 45, 955), clamp(endY, OFFENSE_FIELD_TOP_Y, OFFENSE_LOS_Y));
        }
        ctx.stroke();
        ctx.setLineDash([]);

        if (r.routeType !== "go") {
            ctx.fillStyle = "#ffd166";
            ctx.beginPath();
            ctx.arc(r.startX, cutY, 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "#fff6cc";
            ctx.font = "bold 13px Arial";
            ctx.textAlign = "center";
            ctx.fillText(`CUT ${r.cutYards} YDS`, r.startX, cutY - 13);
        }
        ctx.restore();
    }


    function drawPreSnapRoutePanel(rep) {
        const routeLabel = rep.routeType.toUpperCase();
        const cutLabel = rep.routeType === "go" ? "—" : `${rep.routeCutYards} YDS`;

        ctx.save();

        const panelX = 265;
        const panelY = 52;
        const panelW = 470;
        const panelH = 102;

        ctx.fillStyle = "rgba(4, 10, 16, 0.88)";
        ctx.strokeStyle = "rgba(255,255,255,0.28)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        if (ctx.roundRect) {
            ctx.roundRect(panelX, panelY, panelW, panelH, 14);
        } else {
            ctx.rect(panelX, panelY, panelW, panelH);
        }
        ctx.fill();
        ctx.stroke();

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";

        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 16px Arial";
        ctx.fillText("PRE-SNAP ROUTE", 500, panelY + 18);

        ctx.fillStyle = "#5ca8ff";
        ctx.font = "bold 27px Arial";
        ctx.fillText(routeLabel, 410, panelY + 50);

        ctx.fillStyle = "#ffd166";
        ctx.font = "bold 23px Arial";
        ctx.fillText(`CUT ${cutLabel}`, 595, panelY + 50);

        ctx.fillStyle = "rgba(255,255,255,.92)";
        ctx.font = "bold 13px Arial";
        ctx.fillText("L1 / R1 = ROUTE     L2 / R2 = CUT     X = HIKE", 500, panelY + 79);

        ctx.restore();
    }

    function drawPlayer(player, color, label, selected) {
        ctx.save();

        if (selected) {
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 5;
            ctx.beginPath();
            ctx.arc(player.x, player.y, 29, 0, Math.PI * 2);
            ctx.stroke();

            ctx.fillStyle = "#ffffff";
            ctx.beginPath();
            ctx.moveTo(player.x, player.y - 42);
            ctx.lineTo(player.x - 10, player.y - 58);
            ctx.lineTo(player.x + 10, player.y - 58);
            ctx.closePath();
            ctx.fill();
        }

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(player.x, player.y, player.radius || 18, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#071015";
        ctx.font = "bold 13px Arial";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, player.x, player.y + 1);
        ctx.restore();
    }

    function drawBall(ball) {
        ctx.save();
        ctx.translate(ball.x, ball.y);
        ctx.rotate(-0.45);

        ctx.fillStyle = "#8b4a22";
        ctx.beginPath();
        ctx.ellipse(0, 0, 14, 8, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = "#f5e2c8";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(-3, -4);
        ctx.lineTo(4, 4);
        ctx.stroke();
        ctx.restore();
    }



    function drawThrowMeter(rep) {
        const isVisible = !rep.thrown || rep.throwHoldMs > 0;
        if (!isVisible) return;

        const heldMs = rep.throwHolding && rep.throwHeldAt !== null
            ? Math.max(0, performance.now() - rep.throwHeldAt)
            : rep.throwHoldMs;

        const scaledHeldMs = heldMs * (rep.passMeterSpeed ?? 1);
        const progress = clamp(scaledHeldMs / THROW_METER_DURATION_MS, 0, 1);
        const width = 150;
        const height = 12;
        const x = clamp(rep.receiver.x - width / 2, 20, canvas.width - width - 20);
        // In 3D, follow the receiver and sit just above its button symbol.
        // Keep the unchanged 2D position.
        const y = state.viewMode === "3d"
            ? clamp(rep.throwMeter3DY ?? rep.receiver.y - 70, 35, canvas.height - 90)
            : clamp(rep.receiver.y - 54, 38, canvas.height - 38);

        ctx.save();
        ctx.fillStyle = "rgba(4, 9, 13, 0.92)";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(x, y, width, height, 7);
        ctx.fill();
        ctx.stroke();

        const lobWidth = width * LOB_MAX_HOLD_MS / THROW_METER_DURATION_MS;
        const touchWidth = width * (TOUCH_MAX_HOLD_MS - LOB_MAX_HOLD_MS) / THROW_METER_DURATION_MS;
        const bulletWidth = width - lobWidth - touchWidth;

        ctx.fillStyle = "rgba(125, 211, 252, 0.45)";
        ctx.fillRect(x, y, lobWidth, height);
        ctx.fillStyle = "rgba(250, 204, 21, 0.45)";
        ctx.fillRect(x + lobWidth, y, touchWidth, height);
        ctx.fillStyle = "rgba(248, 113, 113, 0.45)";
        ctx.fillRect(x + lobWidth + touchWidth, y, bulletWidth, height);

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(x, y, width * progress, height);

        const markerX = x + width * progress;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(markerX, y - 4);
        ctx.lineTo(markerX, y + height + 4);
        ctx.stroke();

        ctx.fillStyle = "#f8fafc";
        ctx.font = "bold 10px Arial";
        ctx.textAlign = "center";
        ctx.fillText("LOB", x + lobWidth / 2, y - 8);
        ctx.fillText("TOUCH", x + lobWidth + touchWidth / 2, y - 8);
        ctx.fillText("BULLET", x + lobWidth + touchWidth + bulletWidth / 2, y - 8);

        const passType = scaledHeldMs < LOB_MAX_HOLD_MS ? "LOB" : scaledHeldMs < TOUCH_MAX_HOLD_MS ? "TOUCH" : "BULLET";
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 11px Arial";
        ctx.fillText(passType, x + width / 2, y + 28);
        ctx.restore();
    }

    function drawCatchMeter(rep) {
        if (!rep.catchMeterEnabled) return;

        const profile = catchMeterProfile(rep);
        const progress = clamp(currentCatchMeterProgress(rep), 0, 1);
        const width = 150;
        const height = 12;
        const x = clamp(rep.receiver.x - width / 2, 20, canvas.width - width - 20);
        const y = clamp(rep.receiver.y + 46, 38, canvas.height - 38);

        ctx.save();
        ctx.fillStyle = "rgba(4, 9, 13, 0.92)";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(x, y, width, height, 7);
        ctx.fill();
        ctx.stroke();

        // Madden-style timing zones: neutral before green, green release window,
        // then red for a late release. The marker itself shows current progress.
        ctx.fillStyle = "rgba(148, 163, 184, 0.38)";
        ctx.fillRect(x, y, width * profile.sweetStart, height);

        const sweetX = x + width * profile.sweetStart;
        const sweetWidth = width * (profile.sweetEnd - profile.sweetStart);
        ctx.fillStyle = "rgba(34, 197, 94, 0.78)";
        ctx.fillRect(sweetX, y, sweetWidth, height);

        const lateX = x + width * profile.sweetEnd;
        ctx.fillStyle = "rgba(239, 68, 68, 0.78)";
        ctx.fillRect(lateX, y, width * (1 - profile.sweetEnd), height);

        const markerX = x + width * progress;
        ctx.strokeStyle = "#071015";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(markerX, y - 4);
        ctx.lineTo(markerX, y + height + 4);
        ctx.stroke();

        ctx.fillStyle = "#f8fafc";
        ctx.font = "bold 10px Arial";
        ctx.textAlign = "center";
        ctx.fillText(
            isDifficultCatchTraining()
                ? "PRESS EARLY ENOUGH • CHOOSE TYPE • RELEASE IN SMALL GREEN"
                : `${BUTTON_SYMBOLS[rep.catchType.button]} ${rep.catchType.name.toUpperCase()} — RELEASE IN GREEN`,
            x + width / 2,
            y - 8
        );
        ctx.restore();
    }

    function drawCatchPrompt(player, buttonName) {
        ctx.save();
        const x = player.x + 36;
        const y = player.y - 35;

        ctx.fillStyle = "rgba(10, 15, 22, 0.9)";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(x - 25, y - 22, 50, 44, 10);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 15px Arial";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(BUTTON_LABELS[buttonName], x, y);
        ctx.restore();
    }

    function drawMiniLegend(left, right) {
        ctx.save();
        ctx.fillStyle = "rgba(4, 9, 13, 0.68)";
        ctx.fillRect(18, 18, 315, 42);
        ctx.fillStyle = "#f1f5f9";
        ctx.font = "bold 15px Arial";
        ctx.textAlign = "left";
        ctx.fillText(left, 32, 44);
        ctx.fillText(right, 177, 44);
        ctx.restore();
    }

    function drawCenterMessage(title, subtitle) {
        ctx.save();
        ctx.fillStyle = "rgba(4, 9, 13, 0.78)";
        ctx.fillRect(235, 218, 530, 150);

        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.font = "bold 31px Arial";
        ctx.fillText(title, 500, 275);

        ctx.fillStyle = "#b9c5d5";
        ctx.font = "20px Arial";
        ctx.fillText(subtitle, 500, 320);
        ctx.restore();
    }

    function beep(frequency, duration, volume=0.055) {
        try {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            const audio = new AudioContextClass();
            const oscillator = audio.createOscillator();
            const gain = audio.createGain();
            oscillator.frequency.value = frequency;
            gain.gain.value = volume;
            oscillator.connect(gain);
            gain.connect(audio.destination);
            oscillator.start();
            gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + duration);
            oscillator.stop(audio.currentTime + duration);
        } catch (error) {
            // Audio feedback is optional.
        }
    }

    // Catch-input reminder: two short descending alarm pulses, distinct from
    // the ordinary confirmation beeps. Soft attack/release avoids headphone clicks.
    function lateCatchWarningChirp() {
        try {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextClass) return;
            const audio = new AudioContextClass();
            const start = audio.currentTime;
            for (const offset of [0, 0.19]) {
                const oscillator = audio.createOscillator();
                const gain = audio.createGain();
                const t = start + offset;
                oscillator.type = "triangle";
                oscillator.frequency.setValueAtTime(780, t);
                oscillator.frequency.exponentialRampToValueAtTime(480, t + 0.135);
                gain.gain.setValueAtTime(0.0001, t);
                gain.gain.linearRampToValueAtTime(0.09, t + 0.012);
                gain.gain.setValueAtTime(0.09, t + 0.085);
                gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
                oscillator.connect(gain);
                gain.connect(audio.destination);
                oscillator.start(t);
                oscillator.stop(t + 0.15);
            }
            window.setTimeout(() => audio.close().catch(() => {}), 550);
        } catch (error) {
            // Sound is optional when the browser blocks audio.
        }
    }

    function vibrate(duration, magnitude) {
        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        const pad =
            (state.gamepadIndex !== null && pads[state.gamepadIndex])
                ? pads[state.gamepadIndex]
                : Array.from(pads).find(Boolean) || null;

        if (!pad) return;

        const safeDuration = clamp(Number(duration) || 0, 1, 2000);
        const safeMagnitude = clamp(Number(magnitude) || 0, 0, 1);

        // Browsers commonly expose controller rumble in one of two ways:
        // 1) vibrationActuator.playEffect("dual-rumble", ...)
        // 2) hapticActuators[0].pulse(magnitude, duration)
        // Try the richer DualSense-style API first, then fall back to pulse().
        const vibrationActuator = pad.vibrationActuator;
        const hapticActuator = Array.isArray(pad.hapticActuators)
            ? pad.hapticActuators[0]
            : pad.hapticActuators?.[0];

        const tryPulseFallback = () => {
            const pulseActuator =
                (hapticActuator && typeof hapticActuator.pulse === "function")
                    ? hapticActuator
                    : (vibrationActuator && typeof vibrationActuator.pulse === "function")
                        ? vibrationActuator
                        : null;

            if (!pulseActuator) return;

            try {
                const result = pulseActuator.pulse(safeMagnitude, safeDuration);
                if (result?.catch) result.catch(() => {});
            } catch (error) {
                // Haptic feedback is optional if the browser/controller blocks it.
            }
        };

        if (vibrationActuator && typeof vibrationActuator.playEffect === "function") {
            try {
                const result = vibrationActuator.playEffect("dual-rumble", {
                    startDelay: 0,
                    duration: safeDuration,
                    weakMagnitude: safeMagnitude,
                    strongMagnitude: safeMagnitude
                });

                if (result?.catch) {
                    result.catch(() => tryPulseFallback());
                }
                return;
            } catch (error) {
                tryPulseFallback();
                return;
            }
        }

        tryPulseFallback();
    }

    function loop(now) {
        // Always poll PS/Home, even while paused, idle, complete, or using Infinite reps.
        if (checkPsHomeButton()) return;

        const dt = Math.min((now - state.lastTime) / 1000, 0.033);
        state.lastTime = now;
        update(dt, now);
        requestAnimationFrame(loop);
    }

    function ensure3DSelectors() {
        const host = ui.difficulty?.parentElement || ui.mode?.parentElement || ui.start?.parentElement;
        if(!host) return;
        function add(id, title, options, initial, callback) {
            let el=document.getElementById(id);
            if(!el){
                el=document.createElement("select");el.id=id;
                for(const [value,name] of options){const opt=document.createElement("option");opt.value=value;opt.textContent=name;el.appendChild(opt);}
                const label=document.createElement("label");label.style.cssText="display:inline-flex;align-items:center;gap:7px;margin-left:10px";
                label.append(document.createTextNode(title+" "),el);host.appendChild(label);
            }
            el.value=initial;el.addEventListener("change",callback);
        }
        try {state.viewMode=localStorage.getItem("wurdCatchViewMode") === "2d"?"2d":"3d";}catch(e){}
        add("practiceViewSelect","Field view",[["3d","3D Perspective"],["2d","2D Overhead"]],state.viewMode, e=>{
            state.viewMode=e.target.value;
            try{localStorage.setItem("wurdCatchViewMode",state.viewMode);}catch(e){}
        });
        add("passScenarioSelect","Pass coverage",[["mixed","Mixed reads"],["underneath","LB underneath"],["deep","Deep safety"],["cross","Crossing lane"]],"mixed",e=>{state.passScenario=e.target.value;});
    }

    function ensureCatchTrainingSelector() {
        let select = document.getElementById("catchTrainingSelect");
        if (select) return select;

        select = document.createElement("select");
        select.id = "catchTrainingSelect";
        select.innerHTML = `
            <option value="difficult">Difficult Catch Training</option>
            <option value="normal">Normal Catch Training</option>
        `;

        const label = document.createElement("label");
        label.textContent = "Catch training ";
        label.style.display = "inline-flex";
        label.style.alignItems = "center";
        label.style.gap = "8px";
        label.style.marginLeft = "10px";
        label.appendChild(select);

        const anchor = ui.catchMeterMin || ui.difficulty || ui.mode;
        const host = anchor?.parentElement || ui.start?.parentElement;
        if (host) host.appendChild(label);

        return select;
    }

    function loadCatchTrainingSetting() {
        const select = ensureCatchTrainingSelector();
        let saved = "difficult";
        try {
            const stored = localStorage.getItem(CATCH_TRAINING_STORAGE_KEY);
            if (stored === "normal" || stored === "difficult") saved = stored;
        } catch (error) {}
        state.catchTrainingMode = saved;
        if (select) select.value = saved;
    }

    function saveCatchTrainingSetting() {
        const select = document.getElementById("catchTrainingSelect");
        if (!select) return;
        state.catchTrainingMode = select.value === "normal" ? "normal" : "difficult";
        try {
            localStorage.setItem(CATCH_TRAINING_STORAGE_KEY, state.catchTrainingMode);
        } catch (error) {}
        if (!state.running && state.mode === "offense") {
            setInstruction(state.catchTrainingMode === "difficult"
                ? "Difficult Catch Training selected. Read coverage, choose the catch type, then hit the small green window."
                : "Normal Catch Training selected. Press Start Drill.");
        }
    }

    function loadPassMeterSpeedSetting() {
        let speed = 1.5;
        try {
            const saved = Number(localStorage.getItem(PASS_METER_SPEED_STORAGE_KEY));
            if (PASS_METER_SPEEDS.includes(saved)) speed = saved;
        } catch (error) {}
        state.passMeterSpeed = speed;

        const select = document.createElement("select");
        select.id = "passMeterSpeedSelect";
        const names = ["Normal (1.0×)", "Slightly Fast (1.25×)", "Fast (1.5×)", "Very Fast (2.0×)", "Extreme (2.5×)"];
        PASS_METER_SPEEDS.forEach((value, index) => {
            const option = document.createElement("option");
            option.value = String(value);
            option.textContent = names[index];
            select.appendChild(option);
        });
        select.value = String(speed);
        select.title = "Changes pass meter speed starting with the next repetition.";
        const label = document.createElement("label");
        label.textContent = "Pass Meter Speed";
        label.appendChild(select);
        const anchor = ui.catchMeterMin?.parentElement || ui.difficulty?.parentElement;
        if (anchor) anchor.insertAdjacentElement("afterend", label);
        else ui.start?.parentElement?.appendChild(label);
        select.addEventListener("change", () => {
            const value = Number(select.value);
            if (!PASS_METER_SPEEDS.includes(value)) return;
            state.passMeterSpeed = value;
            try {
                localStorage.setItem(PASS_METER_SPEED_STORAGE_KEY, String(value));
            } catch (error) {}
        });
    }

    function loadCatchMeterMinimumSetting() {
        const allowed = new Set(["0", "5", "10", "20"]);
        let saved = "5";

        try {
            const stored = localStorage.getItem(CATCH_METER_MIN_STORAGE_KEY);
            if (stored && allowed.has(stored)) saved = stored;
        } catch (error) {
            // localStorage may be unavailable in some private/browser modes.
        }

        if (ui.catchMeterMin) {
            ui.catchMeterMin.value = saved;
        }
        state.catchMeterMinYards = Number(saved);
    }

    function saveCatchMeterMinimumSetting() {
        if (!ui.catchMeterMin) return;

        const value = ["0", "5", "10", "20"].includes(ui.catchMeterMin.value)
            ? ui.catchMeterMin.value
            : "5";

        state.catchMeterMinYards = Number(value);

        try {
            localStorage.setItem(CATCH_METER_MIN_STORAGE_KEY, value);
        } catch (error) {
            // The selector still works for this session if storage is unavailable.
        }
    }

    ensure3DSelectors();
    loadOffenseRouteSettings();
    loadCatchMeterMinimumSetting();
    loadPassMeterSpeedSetting();
    loadCatchTrainingSetting();
    ui.catchMeterMin?.addEventListener("change", saveCatchMeterMinimumSetting);
    document.getElementById("catchTrainingSelect")?.addEventListener("change", saveCatchTrainingSetting);

    window.addEventListener("gamepadconnected", event => {
        state.gamepadIndex = event.gamepad.index;
    });

    window.addEventListener("gamepaddisconnected", event => {
        if (state.gamepadIndex === event.gamepad.index) {
            state.gamepadIndex = null;
        }
    });

    window.addEventListener("keydown", event => {
        if (
            ["KeyW", "KeyA", "KeyS", "KeyD", "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6"]
                .includes(event.code)
        ) {
            event.preventDefault();
        }

        if (state.paused) return;

        state.keysDown.add(event.code);
        const mapped = keyboardButtonForCode(event.code);
        if (mapped !== null) {
            state.keyboardButtons.add(mapped);
            if (!event.repeat) {
                state.keyboardPressed.add(mapped);
            }
        }

    });

    window.addEventListener("keyup", event => {
        state.keysDown.delete(event.code);

        const mapped = keyboardButtonForCode(event.code);
        if (mapped !== null) {
            const wasDown = state.keyboardButtons.delete(mapped);
            if (wasDown && !state.paused) {
                state.keyboardReleased.add(mapped);
            }
        }
    });

    // Universal WURD practice controls:
    // D-pad Up starts or restarts this practice.
    window.addEventListener("wurd:practice-start", () => {
        startDrill();
    });

    // D-pad Down pauses or resumes this practice.
    window.addEventListener("wurd:practice-pause", event => {
        if (!state.running || state.phase === "complete") {
            state.paused = false;
            state.pauseStartedAt = 0;

            if (window.WurdPracticeControls?.isPaused()) {
                window.WurdPracticeControls.setPaused(false);
            }
            return;
        }

        const shouldPause = Boolean(event.detail?.paused);

        if (shouldPause === state.paused) {
            return;
        }

        if (shouldPause) {
            state.paused = true;
            state.pauseStartedAt = performance.now();

            state.keysDown.clear();
            state.keyboardButtons.clear();
            state.keyboardPressed.clear();
            state.keyboardReleased.clear();

            if (state.rep?.kind === "offense" && !state.rep.thrown) {
                state.rep.throwHolding = false;
                state.rep.throwHeldAt = null;
                state.rep.throwHoldMs = 0;
            }

            if (
                state.rep?.kind === "offense" &&
                state.rep.catchMeterStarted &&
                !state.rep.catchMeterLocked
            ) {
                state.rep.catchHolding = false;
                state.rep.catchHeldAt = null;
                state.rep.catchHoldMs = 0;
                state.rep.catchButtonHeld = null;
                state.rep.catchMeterStarted = false;
                state.rep.catchMeterStartedAt = null;
                state.rep.catchMeterLocked = false;
            }

            syncCurrentControllerButtons();
            return;
        }

        const pausedFor = Number(event.detail?.pausedFor) ||
            Math.max(0, performance.now() - state.pauseStartedAt);

        state.paused = false;
        state.pauseStartedAt = 0;

        if (state.phase === "result" && state.nextRepAt > 0) {
            state.nextRepAt += pausedFor;
        }

        if (state.rep?.startedAt) {
            state.rep.startedAt += pausedFor;
        }

        state.lastTime = performance.now();
        syncCurrentControllerButtons();
    });

    ui.start.addEventListener("click", startDrill);
    ui.reset.addEventListener("click", resetDrill);

    ui.mode.addEventListener("change", () => {
        if (!state.running) {
            state.mode = ui.mode.value;
            setInstruction(
                state.mode === "offense"
                    ? (state.catchTrainingMode === "difficult"
                        ? "Offense + Difficult Catch Training selected. Read coverage, choose the catch type, then time the small green window."
                        : "Offense mode selected. Press Start Drill.")
                    : "Defense mode selected. Press Start Drill."
            );
        }
    });

    resetDrill();
    requestAnimationFrame(loop);
    window.addEventListener("wurd:practice-stop", () => {
        state.running=false; state.paused=false; state.pauseStartedAt=0; state.phase="idle"; state.rep=null; state.nextRepAt=0;
        state.keysDown.clear(); state.keyboardButtons.clear(); state.keyboardPressed.clear(); state.keyboardReleased.clear();
        setInstruction("Stopped. Change settings or press D-pad Up to restart."); setTiming("");
    });
})();

// Load shared controls if the template has not already included them.
if (!window.WurdPracticeControls && !document.querySelector('script[src*="practice_controls.js"]')) {
    const shared = document.createElement("script"); shared.src = "/static/practice_controls.js"; document.head.appendChild(shared);
}
