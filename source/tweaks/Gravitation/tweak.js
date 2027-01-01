// Gravitation, ported from Tweak.xm to jinsb JavaScript. The physics is UIKit Dynamics, run by SpringBoard itself.
// Running on every icon grid on screen (widgets, Control Center) follows the approach of Gravity.h in
// Eld3rly/lara-f2 (AGPL-3.0, https://github.com/Eld3rly/lara-f2).

// Dragging the fallen icons follows the idea of Julio Verne's Gravity (https://github.com/julioverne/Gravity),
// and the light shake uses lara-f2's values (0.8 g, ready again below 0.35 g, 0.9 s apart).

const app = () => cls("UIApplication").sharedApplication();
const num = (key, lo, hi) => Math.min(hi, Math.max(lo, Number(pref(key)) || 0));
const now = () => Date.now() / 1000;

let root = null, dock = null, dockList = null, searched = 0;
const falls = [];               // one for each grid whose icons are down
let allDown = false;            // "All pages": every page drops when you get to it
let ccDown = false;             // "This page": Control Center is down
let enabled = true, clock = null, ticks = 0, lastTick = 0, lastToggle = 0;
let lastPage = null, ccSeen = false;
let motion = null, shakeClock = null, sensed = false, latched = false;
let tapView = null, tap = null, target = null, held = null;

const everyPage = () => pref("scope") !== "This page";
const ccWanted = () => !!pref("controlcenter") && (everyPage() ? allDown : ccDown);
const fallOf = list => falls.find(f => f.list.isEqual_(list));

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
// these objects never change, so they are asked for once
const kept = {};
const keep = (name, make) => kept[name] || (kept[name] = make());
function homeShown() {
  if (!keep("app", app).isShowingHomescreen()) return false;
  return !keep("lock", () => cls("SBLockScreenManager").sharedInstance()).isUILocked();
}
function controlCenterOpen() {
  const c = keep("cc", () => { const k = cls("SBControlCenterCoordinator"); return k && k.sharedInstanceIfExists(); });
  return !!c && c.isVisible();
}
function busy() {
  const m = keep("icons", () => cls("SBIconController").sharedInstance().iconManager());
  return m.isEditing() || m.isIconDragging() || m.hasOpenFolder();
}

// ---------- icon grids ----------
// Every grid that is on screen now: the home page (or Today view), or Control Center's when that is open.
function grids(inControlCenter) {
  const home = root.window();
  return views("SBIconListView").filter(list => {
    const win = list.window();
    if (!win || win.isHidden() || list.isHidden()) return false;
    if (win.isEqual_(home) === inControlCenter) return false;
    if (dockList && list.isEqual_(dockList)) return false;
    const b = list.bounds(), s = win.bounds();
    if (b[2] < 100 || b[3] < 80) return false;
    const r = list.convertRect_toView_(b, win);
    const x = r[0] + r[2] / 2, y = r[1] + r[3] / 2;
    return x > 0 && x < s[2] && y > 0 && y < s[3];
  });
}
function iconViewsOf(list) {
  for (const name of ["visibleIconViews", "iconViews"]) {
    if (!list.respondsToSelector_(name)) continue;
    let found = list.call(name);
    if (found && !Array.isArray(found) && found.respondsToSelector_("allObjects")) found = found.allObjects();
    if (Array.isArray(found) && found.length) return found;
  }
  return list.subviews();
}
function isWidget(v) {
  if (!v.respondsToSelector_("icon")) return false;
  const icon = v.icon();
  return !!icon && icon.respondsToSelector_("isWidgetIcon") && icon.isWidgetIcon();
}

// ---------- motion: tilt and shake ----------
function startMotion() {
  if (motion) return true;
  const c = cls("CMMotionManager");
  if (!c) { log("no CoreMotion here"); return false; }
  motion = c.alloc().init();
  motion.setDeviceMotionUpdateInterval_(0.1);
  motion.startDeviceMotionUpdates();
  whenGone(motion, "stopDeviceMotionUpdates", 0);
  return true;
}
function stopMotionIfIdle() {
  if (!motion || shakeClock || (pref("tilt") && falls.length)) return;
  motion.stopDeviceMotionUpdates();
  motion = null;
}
function readTilt() {           // which way is down, in screen coordinates
  const data = motion && motion.deviceMotion();
  if (!data) return null;
  const g = data.gravity();     // [x, y, z]
  return [g[0], -g[1]];
}
function feelShake() {
  const data = motion && motion.deviceMotion();
  if (!data) return;
  sensed = true;
  const a = data.userAcceleration(), force = Math.hypot(a[0], a[1], a[2]);
  const needed = num("shakeforce", 0.4, 2.5);
  if (force > needed && !latched) toggle("shake");
  latched = force > 0.35 && (latched || force > needed);
}
function watchShake() {
  const want = enabled && !!pref("shake") && !!pref("light");
  if (want && !shakeClock && startMotion()) {
    shakeClock = every(0.1, () => { try { feelShake(); } catch (e) { log("shake:", String(e)); } });
  } else if (!want && shakeClock) {
    shakeClock(); shakeClock = null; sensed = false;
    stopMotionIfIdle();
  }
}

// ---------- dragging ----------
function removePan(view, pan) { if (pan) view.removeGestureRecognizer_(pan); }
function addPan(view) {
  if (!target || !pref("dragicons")) return null;
  const pan = cls("UIPanGestureRecognizer").alloc().initWithTarget_action_(target, "drag:");
  pan.setMaximumNumberOfTouches_(1);
  pan.setDelegate_(target);
  view.addGestureRecognizer_(pan);
  whenGone(pan, "setEnabled:", 0);
  return pan;
}
function release() {
  if (!held) return;
  held.fall.animator.removeBehavior_(held.link);
  held = null;
}
function drag(g) {
  const state = g.state();
  if (state === 1) {
    release();
    const view = g.view();
    const fall = falls.find(f => !f.returning && f.items.some(v => v.isEqual_(view)));
    if (!fall) return;
    const touch = g.locationInView_(view), b = view.bounds();
    const link = cls("UIAttachmentBehavior").alloc().initWithItem_offsetFromCenter_attachedToAnchor_(
      view, [touch[0] - b[2] / 2, touch[1] - b[3] / 2], view.center());
    link.setLength_(b[3] / 4);
    link.setDamping_(4);
    link.setFrequency_(15);
    fall.animator.addBehavior_(link);
    held = { fall, link, half: [b[2] / 2, b[3] / 2], size: fall.list.bounds() };
  } else if (state === 2 && held) {
    const p = g.locationInView_(held.fall.list);
    held.link.setAnchorPoint_([0, 1].map(k => Math.max(held.half[k], Math.min(held.size[k + 2] - held.half[k], p[k]))));
  } else if (state >= 3) release();
}

// ---------- the dock ----------
// Its icons are added to the end of the page's fall, and can be taken back out when the page is left.
function dockOut(f) {
  const iconView = cls("SBIconView");
  const icons = dockList.subviews().filter(v => v.isKindOfClass_(iconView) && !v.isHidden());
  if (!icons.length) return;
  const plate = dock.backgroundView();
  whenGone(dockList, "setIconsNeedLayout", 0); whenGone(dockList, "layoutIconsNow", 0);
  whenGone(plate, "setHidden:", 0); whenGone(dock, "setUserInteractionEnabled:", 1);
  for (const v of icons) {
    const p = dockList.convertPoint_toView_(v.center(), f.list);
    f.list.addSubview_(v); v.setCenter_(p);
    f.items.push(v); f.places.push(p);
  }
  f.docked = icons.length;
  plate.setHidden_(true);
  dock.setUserInteractionEnabled_(false);
}
function showDock() {
  dockList.setIconsNeedLayout(); dockList.layoutIconsNow();
  dock.backgroundView().setHidden_(false);
  dock.setUserInteractionEnabled_(true);
}
function returnDock(f) {
  release();
  for (let i = f.items.length - f.docked; i < f.items.length; i++) {
    const v = f.items[i];
    removePan(v, f.pans[i]);
    f.gravity.removeItem_(v); f.walls.removeItem_(v); f.body.removeItem_(v);
    v.setTransform_(identity); v.setCenter_(f.places[i]);
  }
  const keepCount = f.items.length - f.docked;
  f.items.length = keepCount; f.places.length = keepCount; f.pans.length = keepCount;
  f.docked = 0;
  showDock();
}

// ---------- drop and lift ----------
const identity = [1, 0, 0, 1, 0, 0];
const settle = f => f.items.forEach((v, i) => { v.setTransform_(identity); v.setCenter_(f.places[i]); });
function forget(f) {            // stop the physics and take the fall off the list
  const i = falls.indexOf(f);
  if (i < 0) return false;
  falls.splice(i, 1);
  if (held && held.fall === f) release();
  f.items.forEach((v, k) => removePan(v, f.pans[k]));
  f.animator.removeAllBehaviors();
  return true;
}
function restore(f) {
  settle(f);
  if (f.docked) showDock();
  if (f.list.respondsToSelector_("layoutIconsNow")) { f.list.setIconsNeedLayout(); f.list.layoutIconsNow(); }
  stopMotionIfIdle();
}
// Animated: one 0.45 s animation, played by iOS itself (as in lara-f2).
function lift(which, animated) {
  const gone = which.filter(forget);
  if (!gone.length) return;
  if (!animated) { gone.forEach(restore); return; }
  const view = cls("UIView");
  view.beginAnimations_context_(null, null);
  view.setAnimationDuration_(0.45);
  view.setAnimationCurve_(0);
  for (const f of gone) { f.returning = true; settle(f); }
  view.commitAnimations();
  after(0.5, () => gone.forEach(f => { if (!fallOf(f.list)) restore(f); }));
}
function liftAll(animated) { allDown = false; ccDown = false; lift(falls.slice(), animated); }

function addPhysics(f, page) {
  f.animator = cls("UIDynamicAnimator").alloc().initWithReferenceView_(f.list);
  whenGone(f.animator, "removeAllBehaviors", 0);
  whenGone(f.list, "setIconsNeedLayout", 0); whenGone(f.list, "layoutIconsNow", 0);

  const walls = f.walls = cls("UICollisionBehavior").alloc().initWithItems_(f.items);
  if (page) {                     // floor above the dock, ceiling under the status bar
    const size = f.list.bounds(), width = size[2], height = size[3], top = 48;
    let floor = height - 4;
    if (pref("floor") !== "Bottom of the screen" && dock && !f.docked) {
      const y = dock.convertPoint_toView_([0, 0], f.list)[1];
      if (y > height / 2 && y < height) floor = y - 4;
    }
    const a = [0, top], b = [width, top], c = [width, floor], d = [0, floor];
    walls.addBoundaryWithIdentifier_fromPoint_toPoint_("top", a, b);
    walls.addBoundaryWithIdentifier_fromPoint_toPoint_("right", b, c);
    walls.addBoundaryWithIdentifier_fromPoint_toPoint_("floor", c, d);
    walls.addBoundaryWithIdentifier_fromPoint_toPoint_("left", d, a);
  } else walls.setTranslatesReferenceBoundsIntoBoundary_(true);

  const spin = num("spin", 0, 300) / 100, burst = pref("style") === "Burst";
  const body = f.body = cls("UIDynamicItemBehavior").alloc().initWithItems_(f.items);
  body.setElasticity_(num("bounce", 0, 100) / 100);
  body.setFriction_(num("friction", 0, 100) / 100);
  body.setResistance_(num("drag", 0, 100) / 25);
  body.setAngularResistance_(num("drag", 0, 100) / 25);
  body.setAllowsRotation_(spin > 0);

  const down = (pref("tilt") && startMotion() && readTilt()) || [0, 1];
  f.down = down;
  f.strength = num("gravity", 0, 300) / 100;
  f.gravity = cls("UIGravityBehavior").alloc().initWithItems_(f.items);
  f.gravity.setGravityDirection_([down[0] * f.strength, down[1] * f.strength]);
  f.animator.addBehavior_(walls);
  f.animator.addBehavior_(body);

  const mid = [0, 1].map(k => f.places.reduce((sum, p) => sum + p[k], 0) / f.places.length);
  const power = num("power", 0, 300) / 100;
  f.items.forEach((item, i) => {
    const chance = Math.random() * 2 - 1;
    if (spin > 0) body.addAngularVelocity_forItem_(chance * spin * (burst ? 9 : 2.5), item);
    if (!burst) return;
    let dx = f.places[i][0] - mid[0], dy = f.places[i][1] - mid[1], far = Math.hypot(dx, dy);
    if (far < 1) { dx = chance; dy = -1; far = Math.hypot(dx, dy); }
    const speed = power * (900 + 300 * chance);
    body.addLinearVelocity_forItem_([dx / far * speed, dy / far * speed - 250 * power], item);
  });
  f.animator.addBehavior_(f.gravity);
}
function drop(list, inCC) {
  if (fallOf(list)) return;
  const iconView = cls("SBIconView");
  const f = { list, inCC, items: [], places: [], pans: [], docked: 0, started: now(), returning: false, active: true };
  for (const v of iconViewsOf(list)) {
    if (!v.isKindOfClass_(iconView) || v.isHidden() || (!inCC && !pref("widgets") && isWidget(v))) continue;
    f.items.push(v); f.places.push(v.center());
  }
  const page = !inCC && list.isEqual_(root.currentIconListView());
  if (page && pref("dock") && dock && dockList && !falls.some(x => x.docked)) dockOut(f);
  if (!f.items.length) return;
  addPhysics(f, page);
  f.pans = f.items.map(addPan);
  falls.push(f);
}

// ---------- the clock, only while something is (or should be) down ----------
function startClock() {
  if (clock) return;
  ticks = 0; lastTick = now(); lastPage = null; ccSeen = false;
  clock = every(0.15, () => {
    try { tick(); } catch (e) { log("tick:", String(e)); liftAll(false); }
  });
}
function check() {
  const cc = controlCenterOpen();
  if (cc) {
    for (const f of falls) f.active = f.inCC;
    // one check later than it opened, so that it has finished sliding in
    if (ccSeen && ccWanted() && !falls.some(f => f.inCC)) grids(true).forEach(list => drop(list, true));
    ccSeen = true;
    return;
  }
  ccSeen = false;
  lift(falls.filter(f => f.inCC), false);
  if (!homeShown()) return;
  const m = keep("icons", () => cls("SBIconController").sharedInstance().iconManager());
  if (m.isEditing() || m.isIconDragging()) { liftAll(false); return; }
  const page = root.currentIconListView();
  if (!page) return;
  if (!lastPage || !page.isEqual_(lastPage)) {      // just swiped: act at the next check
    lastPage = page;
    for (const f of falls) {
      f.active = f.list.isEqual_(page);
      if (f.docked && !f.active) returnDock(f);
    }
    return;
  }
  let f = fallOf(page), again = false;
  if (f) {
    f.active = true;
    // SpringBoard may have made new icon views while this page was away: drop those instead
    if (f.items.length && !f.items[0].superview().isEqual_(page)) {
      forget(f); if (f.docked) showDock();
      f = null; again = true;
    }
  }
  if (!f && (again || (everyPage() && allDown)) && !m.hasOpenFolder() && page.respondsToSelector_("layoutIconsNow")) drop(page, false);
}
function tick() {
  const began = now(), gap = began - lastTick;
  lastTick = began;
  if (pref("tilt") && falls.length) {
    const t = readTilt();
    if (t) for (const f of falls) {
      if (!f.active || Math.abs(t[0] - f.down[0]) + Math.abs(t[1] - f.down[1]) <= 0.08) continue;
      f.down = t;
      f.gravity.setGravityDirection_([t[0] * f.strength, t[1] * f.strength]);
    }
  }
  if (++ticks % 4 === 0) {        // every 0.6 s
    check();
    const limit = num("seconds", 0, 300);
    if (limit > 0 && falls.some(f => began - f.started > limit)) liftAll(true);
    if (!falls.length && !allDown && !ccDown) { clock(); clock = null; }
  }
  // for finding the freeze: says whether this script was slow, or something else held SpringBoard up
  const took = now() - began;
  if (took > 0.1) log("slow step: " + Math.round(took * 1000) + " ms");
  else if (gap > 0.5) log("stall outside this script: " + Math.round(gap * 1000) + " ms");
}

// ---------- shake ----------
function toggle(why) {
  try {
    if (!enabled || now() - lastToggle < 0.9 || !find()) return;
    const inCC = controlCenterOpen();
    if (inCC ? !everyPage() && !pref("controlcenter") : !homeShown() || busy()) return;
    lastToggle = now();

    if (everyPage()) {
      if (allDown) liftAll(true);
      else {
        allDown = true;
        if (!inCC || pref("controlcenter")) grids(inCC).forEach(list => drop(list, inCC));
      }
    } else {
      const here = grids(inCC);
      const down = falls.filter(f => here.some(list => f.list.isEqual_(list)));
      if (inCC) ccDown = !ccDown && !down.length;
      if (down.length) lift(down, true);
      else here.forEach(list => drop(list, inCC));
    }
    if (falls.length || allDown || ccDown) startClock();
    log(why + ": " + falls.length + " grids down");
  } catch (e) { log("toggle:", String(e)); liftAll(false); }
}

// ---------- triggers ----------
hook("SpringBoard", "motionEnded:withEvent:", (self, orig, kind, event) => {
  orig();
  // iOS's own (stronger) shake, unless the light one is working
  if (kind === 1 && pref("shake") && !(pref("light") && sensed)) after(0.02, () => toggle("shake"));
});

// Taps and drags need a class of our own. newClass is an internal helper of jinsb's
// "Stay without jinsb" engine, so they are skipped where it is missing.
function gesture() {
  if (typeof newClass !== "function" || !find()) return;
  if (!target) {
    target = newClass("GVJSTarget3", "NSObject", {
      "tap:": ["v24@0:8@16", () => { if (pref("tap")) after(0.02, () => toggle("two-finger double tap")); }],
      "drag:": ["v24@0:8@16", (self, orig, g) => { try { drag(g); } catch (e) { log("drag:", String(e)); } }],
      // a drag that starts on a fallen icon wins over swiping between pages
      "gestureRecognizer:shouldBeRequiredToFailByGestureRecognizer:": ["B32@0:8@16@24",
        (self, orig, mine, other) => other.isKindOfClass_(cls("UIPanGestureRecognizer"))]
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
  watchShake();
  if (!!pref("now") !== startNow) {
    startNow = !!pref("now");
    const already = waitingSince !== 0;
    waitingSince = now();
    if (!already) waitForHome();
  } else liftAll(true);          // the next drop uses the new settings
});
onSwitch(on => {
  enabled = on;
  if (!on) {
    waitingSince = 0;
    liftAll(false);
    if (clock) { clock(); clock = null; }
  }
  watchShake();
  if (tap) tap.setEnabled_(on && !!pref("tap"));
});
after(0.5, gesture);
after(0.6, watchShake);
every(30, () => { if (!falls.length) gesture(); });
log("Gravitation JS 0.3.0");
