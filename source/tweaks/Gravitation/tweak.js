// Gravitation, ported from Tweak.xm to jinsb JavaScript. The physics is UIKit Dynamics, run by SpringBoard itself.

const app = () => cls("UIApplication").sharedApplication();
const num = (key, lo, hi) => Math.min(hi, Math.max(lo, Number(pref(key)) || 0));
const now = () => Date.now() / 1000;

let root = null, dock = null, dockList = null, searched = 0;
let run = null;                 // everything about the current fall; null when icons are at rest
let motion = null;              // CMMotionManager, for the tilt
let tapView = null, tap = null, target = null;
let enabled = true;

// ---------- what is on screen ----------
function find() {
  if (root && root.window() && (!dock || dock.window())) return true;
  if (now() - searched < 5) return !!(root && root.window());
  searched = now();
  root = views("SBRootFolderView")[0] || null;
  dock = views("SBDockView")[0] || null;
  dockList = views("SBDockIconListView")[0] || null;
  return !!root;
}
function homeShown() {
  if (!app().isShowingHomescreen()) return false;
  return !cls("SBLockScreenManager").sharedInstance().isUILocked();
}
function busy() {
  const m = cls("SBIconController").sharedInstance().iconManager();
  return m.isEditing() || m.isIconDragging() || m.hasOpenFolder();
}

// ---------- tilt ----------
function startTilt() {
  const c = cls("CMMotionManager");
  if (!c) { log("no CoreMotion here, tilt is off"); return; }
  motion = motion || c.alloc().init();
  motion.setDeviceMotionUpdateInterval_(1 / 30);
  motion.startDeviceMotionUpdates();
  whenGone(motion, "stopDeviceMotionUpdates", 0);
}
function readTilt() {           // which way is down, in screen coordinates
  const data = motion && motion.deviceMotion();
  if (!data) return null;
  const g = data.gravity();     // [x, y, z]
  return [g[0], -g[1]];
}

// ---------- the dock ----------
function dockOut(page, r) {
  const iconView = cls("SBIconView");
  const icons = dockList.subviews().filter(v => v.isKindOfClass_(iconView) && !v.isHidden());
  if (!icons.length) return;
  const plate = dock.backgroundView();
  whenGone(dockList, "setIconsNeedLayout", 0); whenGone(dockList, "layoutIconsNow", 0);
  whenGone(plate, "setHidden:", 0); whenGone(dock, "setUserInteractionEnabled:", 1);
  for (const v of icons) {
    const p = dockList.convertPoint_toView_(v.center(), page);
    page.addSubview_(v); v.setCenter_(p);
    r.items.push(v); r.places.push(p);
  }
  r.fromDock = icons[0];
  plate.setHidden_(true);
  dock.setUserInteractionEnabled_(false);
}
function dockBack(r) {
  if (!r.fromDock) return;
  dockList.setIconsNeedLayout(); dockList.layoutIconsNow();
  dock.backgroundView().setHidden_(false);
  dock.setUserInteractionEnabled_(true);
}

// ---------- start, tick, stop ----------
function putBack() {
  const r = run;
  if (!r) return;
  run = null;
  if (r.stopClock) r.stopClock();
  r.animator.removeAllBehaviors();
  for (const v of r.items) v.setTransform_([1, 0, 0, 1, 0, 0]);
  dockBack(r);
  r.page.setIconsNeedLayout(); r.page.layoutIconsNow();
  if (motion) motion.stopDeviceMotionUpdates();
}
function end(animated) {
  const r = run;
  if (!r || (r.returning && animated)) return;
  if (!animated) { putBack(); return; }
  r.returning = true;
  if (r.stopClock) { r.stopClock(); r.stopClock = null; }
  r.animator.removeAllBehaviors();
  r.items.forEach((v, i) => {
    const snap = cls("UISnapBehavior").alloc().initWithItem_snapToPoint_(v, r.places[i]);
    snap.setDamping_(0.75);
    r.animator.addBehavior_(snap);
  });
  after(0.7, () => { if (run === r) putBack(); });
}
function tick() {
  const r = run;
  if (!r || r.returning) return;
  const t = pref("tilt") && readTilt();
  if (t && Math.abs(t[0] - r.down[0]) + Math.abs(t[1] - r.down[1]) > 0.03) {
    r.down = t;
    r.gravity.setGravityDirection_([t[0] * r.strength, t[1] * r.strength]);
  }
  if (++r.ticks % 2) return;    // the checks below: 5 times a second
  const current = root.currentIconListView();
  const dockLost = r.fromDock && !r.fromDock.superview().isEqual_(r.page);
  if (!homeShown() || !current || !current.isEqual_(r.page) || busy() || dockLost) { end(false); return; }
  const limit = num("seconds", 0, 300);
  if (limit > 0 && now() - r.started > limit) end(true);
}
function begin(why) {
  if (run || !enabled || !find() || !homeShown() || busy()) return;
  const page = root.currentIconListView();
  if (!page || !page.respondsToSelector_("layoutIconsNow")) return;
  if (!String(page.iconLocation()).startsWith("SBIconLocationRoot")) return;

  const iconView = cls("SBIconView");
  const r = { page, items: [], places: [], fromDock: null, ticks: 0, started: now(), returning: false, down: [0, 1] };
  for (const v of page.subviews()) {
    if (!v.isKindOfClass_(iconView) || v.isHidden() || (!pref("widgets") && v.icon().isWidgetIcon())) continue;
    r.items.push(v); r.places.push(v.center());
  }
  if (pref("dock") && dock && dockList) dockOut(page, r);
  if (!r.items.length) return;

  const size = page.bounds(), width = size[2], height = size[3], top = 48;
  let floor = height - 4;
  if (pref("floor") !== "Bottom of the screen" && dock && !r.fromDock) {
    const y = dock.convertPoint_toView_([0, 0], page)[1];
    if (y > height / 2 && y < height) floor = y - 4;
  }

  r.animator = cls("UIDynamicAnimator").alloc().initWithReferenceView_(page);
  run = r;                      // from here on, putBack() can undo everything
  whenGone(r.animator, "removeAllBehaviors", 0);
  whenGone(page, "setIconsNeedLayout", 0); whenGone(page, "layoutIconsNow", 0);

  const walls = cls("UICollisionBehavior").alloc().initWithItems_(r.items);
  const a = [0, top], b = [width, top], c = [width, floor], d = [0, floor];
  walls.addBoundaryWithIdentifier_fromPoint_toPoint_("top", a, b);
  walls.addBoundaryWithIdentifier_fromPoint_toPoint_("right", b, c);
  walls.addBoundaryWithIdentifier_fromPoint_toPoint_("floor", c, d);
  walls.addBoundaryWithIdentifier_fromPoint_toPoint_("left", d, a);

  const spin = num("spin", 0, 300) / 100, burst = pref("style") === "Burst";
  const body = cls("UIDynamicItemBehavior").alloc().initWithItems_(r.items);
  body.setElasticity_(num("bounce", 0, 100) / 100);
  body.setFriction_(num("friction", 0, 100) / 100);
  body.setResistance_(num("drag", 0, 100) / 25);
  body.setAngularResistance_(num("drag", 0, 100) / 25);
  body.setAllowsRotation_(spin > 0);

  if (pref("tilt")) { startTilt(); r.down = readTilt() || r.down; }
  r.strength = num("gravity", 0, 300) / 100;
  r.gravity = cls("UIGravityBehavior").alloc().initWithItems_(r.items);
  r.gravity.setGravityDirection_([r.down[0] * r.strength, r.down[1] * r.strength]);
  r.animator.addBehavior_(walls);
  r.animator.addBehavior_(body);

  const mid = [0, 1].map(k => r.places.reduce((sum, p) => sum + p[k], 0) / r.places.length);
  const power = num("power", 0, 300) / 100;
  r.items.forEach((item, i) => {
    const chance = Math.random() * 2 - 1;
    if (spin > 0) body.addAngularVelocity_forItem_(chance * spin * (burst ? 9 : 2.5), item);
    if (!burst) return;
    let dx = r.places[i][0] - mid[0], dy = r.places[i][1] - mid[1], far = Math.hypot(dx, dy);
    if (far < 1) { dx = chance; dy = -1; far = Math.hypot(dx, dy); }
    const speed = power * (900 + 300 * chance);
    body.addLinearVelocity_forItem_([dx / far * speed, dy / far * speed - 250 * power], item);
  });
  r.animator.addBehavior_(r.gravity);

  r.stopClock = every(0.1, () => {
    try { tick(); } catch (e) { log("tick:", String(e)); end(false); }
  });
  log(why + ": " + r.items.length + " icons");
}
function toggle(why) {
  try {
    if (!run) begin(why);
    else if (now() - run.started > 1) end(true);
  } catch (e) { log("toggle:", String(e)); end(false); }
}

// ---------- triggers ----------
hook("SpringBoard", "motionEnded:withEvent:", (self, orig, kind, event) => {
  orig();
  if (kind === 1 && pref("shake")) after(0.02, () => toggle("shake"));
});

// The two-finger tap needs a class of our own. newClass is an internal helper of jinsb's
// "Stay without jinsb" engine, so this part is skipped where it is missing.
function gesture() {
  if (typeof newClass !== "function" || !find()) return;
  if (!target) {
    target = newClass("GVJSTarget", "NSObject", {
      "tap:": ["v24@0:8@16", () => { if (pref("tap")) after(0.02, () => toggle("two-finger double tap")); }]
    }).alloc().init();
  }
  if (!tapView || !tapView.isEqual_(root)) {
    if (tap) tap.setEnabled_(false);
    tapView = root;
    tap = cls("UITapGestureRecognizer").alloc().initWithTarget_action_(target, "tap:");
    tap.setNumberOfTapsRequired_(2);
    tap.setNumberOfTouchesRequired_(2);
    root.addGestureRecognizer_(tap);
  }
  tap.setEnabled_(enabled && !!pref("tap"));
}

let startNow = !!pref("now"), waitingSince = 0;
function waitForHome() {
  if (!waitingSince || now() - waitingSince > 30) { waitingSince = 0; return; }
  if (find() && homeShown()) { waitingSince = 0; after(0.5, () => toggle("switch")); return; }
  after(0.33, waitForHome);
}
onPrefs(() => {
  gesture();
  if (!!pref("now") !== startNow) {
    startNow = !!pref("now");
    const already = waitingSince !== 0;
    waitingSince = now();
    if (!already) waitForHome();
  } else if (run) end(true);     // the next start uses the new settings
});
onSwitch(on => {
  enabled = on;
  if (!on) { waitingSince = 0; end(false); }
  if (tap) tap.setEnabled_(on && !!pref("tap"));
});
after(0.5, gesture);
every(10, gesture);
log("Gravitation JS 0.1.0");
