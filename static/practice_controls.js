// VERSION 4: Ignore D-pad commands while feedback dialog is open.
// VERSION 3: Direct WURD home navigation and immediate settings scroll.
(() => {
    "use strict";
    if (window.WurdPracticeControls) return;

    const START_BUTTON = 12; // D-pad Up
    const PAUSE_BUTTON = 13; // D-pad Down

    let activeGamepadIndex = null;
    let previousButtons = [];
    let paused = false;
    let pauseStartedAt = 0;

    function isPressed(button) {
        return Boolean(
            button &&
            (button.pressed || button.value > 0.5)
        );
    }

    function sendEvent(name, detail = {}) {
        window.dispatchEvent(
            new CustomEvent(name, {
                detail
            })
        );
    }

    function createPauseOverlay() {
        if (document.getElementById("wurd-practice-pause-overlay")) {
            return;
        }

        const overlay = document.createElement("div");
        overlay.id = "wurd-practice-pause-overlay";
        overlay.innerHTML = `
            <div class="wurd-pause-box">
                <div class="wurd-pause-title">PAUSED</div>
                <div class="wurd-pause-text">
                    Press the pause button to resume
                </div>
            </div>
        `;

        Object.assign(overlay.style, {
            display: "none",
            position: "fixed",
            inset: "0",
            zIndex: "99999",
            background: "rgba(0, 0, 0, 0.72)",
            alignItems: "center",
            justifyContent: "center"
        });

        const style = document.createElement("style");
        style.textContent = `
            #wurd-practice-pause-overlay .wurd-pause-box {
                background: #151515;
                border: 2px solid #22c55e;
                border-radius: 12px;
                padding: 28px 40px;
                text-align: center;
                color: #ffffff;
                box-shadow: 0 10px 35px rgba(0, 0, 0, 0.55);
            }

            #wurd-practice-pause-overlay .wurd-pause-title {
                font-size: 38px;
                font-weight: bold;
                margin-bottom: 8px;
            }

            #wurd-practice-pause-overlay .wurd-pause-text {
                color: #cccccc;
                font-size: 17px;
            }
        `;

        document.head.appendChild(style);
        document.body.appendChild(overlay);
    }

    function showPauseOverlay(show) {
        createPauseOverlay();

        const overlay = document.getElementById(
            "wurd-practice-pause-overlay"
        );

        overlay.style.display = show ? "flex" : "none";
    }

    function setPaused(value) {
        const nextValue = Boolean(value);

        if (paused === nextValue) {
            return;
        }

        let pausedFor = 0;

        if (nextValue) {
            pauseStartedAt = performance.now();
        } else if (pauseStartedAt) {
            pausedFor = performance.now() - pauseStartedAt;
            pauseStartedAt = 0;
        }

        paused = nextValue;
        document.body.classList.toggle("practice-paused", paused);
        showPauseOverlay(paused);

        sendEvent("wurd:practice-pause", {
            paused,
            pausedFor
        });
    }

    function togglePaused() {
        setPaused(!paused);
    }

    function getActiveGamepad() {
        const gamepads = navigator.getGamepads
            ? navigator.getGamepads()
            : [];

        if (
            activeGamepadIndex !== null &&
            gamepads[activeGamepadIndex]
        ) {
            return gamepads[activeGamepadIndex];
        }

        const gamepad = Array.from(gamepads).find(Boolean);

        if (!gamepad) {
            activeGamepadIndex = null;
            previousButtons = [];
            return null;
        }

        activeGamepadIndex = gamepad.index;
        previousButtons = new Array(gamepad.buttons.length).fill(false);

        return gamepad;
    }

    function scrollToSettings() {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        window.scrollTo({top:0,left:0,behavior:"instant"});
        document.scrollingElement?.scrollTo({top:0,left:0,behavior:"instant"});
    }
    function stopCurrent() {
        sendEvent("wurd:practice-stop");
        setPaused(false);
        scrollToSettings();
        if (document.fullscreenElement && document.exitFullscreen) {
            document.exitFullscreen().then(scrollToSettings, scrollToSettings);
        }
        requestAnimationFrame(scrollToSettings);
    }
    function handleNewButtonPress(buttonIndex) {
        if (document.getElementById("wurd-feedback-dialog")?.open) return;
        if (buttonIndex===12) sendEvent("wurd:practice-start");
        else if (buttonIndex===13) togglePaused();
        else if (buttonIndex===14) { stopCurrent(); window.location.assign("https://wurd-madden.com/"); }
        else if (buttonIndex===15) stopCurrent();
    }
    function createDpad() {
        if(document.getElementById("wurd-dpad")) return;
        const style=document.createElement("style");
        style.textContent=`
        #wurd-dpad{position:fixed;right:8px;bottom:8px;z-index:100001;display:grid;grid-template-columns:repeat(3,auto);grid-template-rows:repeat(3,auto);gap:3px;background:#151515e8;border:1px solid #666;border-radius:9px;padding:6px;color:#fff;font:11px system-ui;box-shadow:0 2px 8px #0008}
        #wurd-dpad button{background:#303030;color:white;border:1px solid #777;border-radius:5px;padding:4px 5px;font:inherit;line-height:1.1;cursor:pointer;min-width:45px;text-align:center}
        #wurd-dpad button:hover,#wurd-dpad button:focus-visible{background:#166534;outline:2px solid #fde047}
        `; document.head.appendChild(style);
        const pad=document.createElement("nav"); pad.id="wurd-dpad";pad.setAttribute("aria-label","Practice D-pad controls");
        [[12,"↑","Restart",2,1],[14,"←","Home",1,2],[15,"→","Settings",3,2],[13,"↓","Pause",2,3]].forEach(([id,arrow,label,col,row])=>{
            const b=document.createElement("button");b.type="button";b.style.gridColumn=col;b.style.gridRow=row;b.textContent=arrow+" "+label;b.onclick=()=>handleNewButtonPress(id);pad.appendChild(b);
        });document.body.appendChild(pad);
        document.addEventListener("fullscreenchange",()=>{(document.fullscreenElement||document.body).appendChild(pad);});
    }

    function controllerLoop() {
        const gamepad = getActiveGamepad();

        if (gamepad) {
            const currentButtons = gamepad.buttons.map(isPressed);

            currentButtons.forEach((buttonIsPressed, index) => {
                const wasPressed = previousButtons[index] || false;
                const justPressed = buttonIsPressed && !wasPressed;

                if (justPressed) {
                    handleNewButtonPress(index, gamepad);
                }
            });

            previousButtons = currentButtons;
        }

        requestAnimationFrame(controllerLoop);
    }

    window.WurdPracticeControls = {
        isPaused() {
            return paused;
        },

        setPaused,

        reset() {
            setPaused(false);
        }
    };

    window.addEventListener("gamepaddisconnected", event => {
        if (event.gamepad.index === activeGamepadIndex) {
            activeGamepadIndex = null;
            previousButtons = [];
        }
    });

    function init(){createPauseOverlay();createDpad();}
    if(document.readyState === "loading") document.addEventListener("DOMContentLoaded",init); else init();

    requestAnimationFrame(controllerLoop);
})();
