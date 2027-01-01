// EdgeSlide, ported from Tweak.xm to jinsb JavaScript (experimental).
// Left out: the custom glass bars. iOS's own volume indicator is left visible instead.
// Needs newClass, which only jinsb's "Stay without jinsb" engine has.

const app = () => cls("UIApplication").sharedApplication();
const num = (key, lo, hi) => { const v = Number(pref(key)); return isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo; };
const clamp = v => Math.max(0, Math.min(1, v));

let turn = 0;                   // 0 upright, 1 / -1 sideways
let screen = null;              // [short side, long side]
let isVolume = true, start = 0, last = 0, atEnd = 0;
let brightness = null, haptic = null, pan = null;

const held = p => turn === 1 ? [p[1], screen[0] - p[0]] : turn === -1 ? [screen[1] - p[1], p[0]] : p;
const heldMove = d => turn === 1 ? [d[1], -d[0]] : turn === -1 ? [-d[1], d[0]] : d;

function level() {
  if (isVolume) return app().volumeControl()._effectiveVolume();
  return brightness ? brightness.brightnessLevel() : cls("UIScreen").mainScreen().brightness();
}
function setLevel(from, v) {
  if (isVolume) app().volumeControl().changeVolumeByDelta_(v <= 0 ? -1 : v >= 1 ? 1 : v - from);
  else if (brightness) brightness.setBrightnessLevel_animated_(v, false);
  else cls("UIScreen").mainScreen().setBrightness_(v);
}

// Should this swipe be ours? Everything else stays with the app underneath.
function shouldBegin(g) {
  const view = g.view();
  let at = g.locationInView_(view);
  const edge = num("edge", 10, 80);
  if (Math.min(at[0], screen[0] - at[0], at[1], screen[1] - at[1]) > edge + 40) return false;
  let by = g.translationInView_(view);
  const o = app().activeInterfaceOrientation();
  turn = o === 3 ? 1 : o === 4 ? -1 : 0;
  at = held([at[0] - by[0], at[1] - by[1]]);
  by = heldMove(by);
  const w = turn ? screen[1] : screen[0], h = turn ? screen[0] : screen[1];
  if (Math.abs(by[1]) < 1.5 * Math.abs(by[0])) return false;      // sideways swipe
  if (at[1] < h * 0.1 || at[1] > h * 0.92) return false;          // Notification Center, home
  if (at[0] > edge && at[0] < w - edge) return false;
  const cc = cls("SBControlCenterCoordinator");
  const shown = cc && cc.sharedInstanceIfExists();
  if (shown && shown.isVisible()) return false;
  isVolume = (at[0] <= edge) !== !!pref("swap");
  return true;
}

function moved(g) {
  const state = g.state();
  if (state === 1) {
    start = last = clamp(level()); atEnd = 0;
    g.setTranslation_inView_([0, 0], g.view());
  } else if (state === 2) {
    const travel = 300 / (num("sensitivity", 30, 300) / 100);
    const by = heldMove(g.translationInView_(g.view()));
    const v = clamp(start - by[1] / travel), end = v <= 0 ? -1 : v >= 1 ? 1 : 0;
    // steps of 3%: every step is a round of messages from JavaScript
    if (Math.abs(v - last) >= 0.03 || (end && v !== last)) { setLevel(last, v); last = v; }
    if (end !== atEnd) {
      atEnd = end;
      if (end && pref("haptics")) {
        haptic = haptic || cls("UIImpactFeedbackGenerator").alloc().initWithStyle_(0);
        haptic.impactOccurred();
      }
    }
  }
}

function setUp() {
  if (typeof newClass !== "function") { log("EdgeSlide needs 'Stay without jinsb' on"); return; }
  const c = cls("_UISystemGestureManager");
  const manager = c && c.sharedInstance();
  if (!manager || !manager.respondsToSelector_("addGestureRecognizer:toDisplayWithIdentity:")) {
    log("no system gestures on this iOS"); return;
  }
  const b = cls("UIScreen").mainScreen().bounds();
  screen = [Math.min(b[2], b[3]), Math.max(b[2], b[3])];
  const bc = cls("SBDisplayBrightnessController");
  brightness = bc ? bc.alloc().init() : null;

  const target = newClass("ESJSTarget", "NSObject", {
    "gestureRecognizerShouldBegin:": ["B24@0:8@16", (self, orig, g) => {
      try { return shouldBegin(g); } catch (e) { log("begin:", String(e)); return false; }
    }],
    "pan:": ["v24@0:8@16", (self, orig, g) => {
      try { moved(g); } catch (e) { log("pan:", String(e)); }
    }]
  }).alloc().init();

  pan = cls("UIPanGestureRecognizer").alloc().initWithTarget_action_(target, "pan:");
  pan.setDelegate_(target);
  pan.setMaximumNumberOfTouches_(1);
  manager.addGestureRecognizer_toDisplayWithIdentity_(pan, cls("UIScreen").mainScreen().displayIdentity());
}

onSwitch(on => { if (pan) pan.setEnabled_(on); });
setUp();
log("EdgeSlide JS 0.1.0");
