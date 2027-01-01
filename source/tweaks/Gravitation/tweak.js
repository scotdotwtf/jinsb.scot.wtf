// Gravitation, ported from Tweak.xm to jinsb JavaScript. The physics is UIKit Dynamics, run by SpringBoard itself.
// Running on every icon grid on screen (widgets, Control Center) follows the approach of Gravity.h in
// Eld3rly/lara-f2 (AGPL-3.0, https://github.com/Eld3rly/lara-f2).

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
  r.owner.fromDock = icons[0];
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
const identity = [1, 0, 0, 1, 0, 0];
const settle = group => group.items.forEach((v, i) => { v.setTransform_(identity); v.setCenter_(group.places[i]); });
function putBack() {
  const r = run;
  if (!r) return;
  run = null;
  if (r.stopClock) r.stopClock();
  for (const g of r.groups) { if (g.animator) g.animator.removeAllBehaviors(); settle(g); }
  dockBack(r);
  for (const g of r.groups) if (g.list.respondsToSelector_("layoutIconsNow")) { g.list.setIconsNeedLayout(); g.list.layoutIconsNow(); }
  if (motion) motion.stopDeviceMotionUpdates();
}
// The way back is one 0.45 s animation, played by iOS itself (as in lara-f2).
function end(animated) {
  const r = run;
  if (!r || (r.returning && animated)) return;
  if (!animated) { putBack(); return; }
  r.returning = true;
  if (r.stopClock) { r.stopClock(); r.stopClock = null; }
  for (const g of r.groups) g.animator.removeAllBehaviors();
  const view = cls("UIView");
  view.beginAnimations_context_(null, null);
  view.setAnimationDuration_(0.45);
  view.setAnimationCurve_(0);
  for (const g of r.groups) settle(g);
  view.commitAnimations();
  after(0.5, () => { if (run === r) putBack(); });
}
function tick() {
  const r = run;
  if (!r || r.returning) return;
  const began = now(), gap = began - r.last;
  r.last = began;
  if (pref("tilt")) {
    const t = readTilt();
    if (t && Math.abs(t[0] - r.down[0]) + Math.abs(t[1] - r.down[1]) > 0.08) {
      r.down = t;
      for (const g of r.groups) g.gravity.setGravityDirection_([t[0] * r.strength, t[1] * r.strength]);
    }
  }
  if (++r.ticks % 4 === 0) {      // the checks: every 0.6 s
    const gone = r.inControlCenter ? !controlCenterOpen()
      : controlCenterOpen() || !homeShown() || busy() || (r.page && !r.page.isEqual_(root.currentIconListView()));
    if (gone) { end(false); return; }
    const limit = num("seconds", 0, 300);
    if (limit > 0 && began - r.started > limit) { end(true); return; }
  }
  // for finding the freeze: says whether this script was slow, or something else held SpringBoard up
  const took = now() - began;
  if (took > 0.1) log("slow step: " + Math.round(took * 1000) + " ms");
  else if (gap > 0.5) log("stall outside this script: " + Math.round(gap * 1000) + " ms");
}
function addPhysics(r, g, walled) {
  g.animator = cls("UIDynamicAnimator").alloc().initWithReferenceView_(g.list);
  whenGone(g.animator, "removeAllBehaviors", 0);
  whenGone(g.list, "setIconsNeedLayout", 0); whenGone(g.list, "layoutIconsNow", 0);

  const walls = cls("UICollisionBehavior").alloc().initWithItems_(g.items);
  if (walled) {                   // the home page: floor above the dock, ceiling under the status bar
    const size = g.list.bounds(), width = size[2], height = size[3], top = 48;
    let floor = height - 4;
    if (pref("floor") !== "Bottom of the screen" && dock && !r.fromDock) {
      const y = dock.convertPoint_toView_([0, 0], g.list)[1];
      if (y > height / 2 && y < height) floor = y - 4;
    }
    const a = [0, top], b = [width, top], c = [width, floor], d = [0, floor];
    walls.addBoundaryWithIdentifier_fromPoint_toPoint_("top", a, b);
    walls.addBoundaryWithIdentifier_fromPoint_toPoint_("right", b, c);
    walls.addBoundaryWithIdentifier_fromPoint_toPoint_("floor", c, d);
    walls.addBoundaryWithIdentifier_fromPoint_toPoint_("left", d, a);
  } else walls.setTranslatesReferenceBoundsIntoBoundary_(true);

  const spin = num("spin", 0, 300) / 100, burst = pref("style") === "Burst";
  const body = cls("UIDynamicItemBehavior").alloc().initWithItems_(g.items);
  body.setElasticity_(num("bounce", 0, 100) / 100);
  body.setFriction_(num("friction", 0, 100) / 100);
  body.setResistance_(num("drag", 0, 100) / 25);
  body.setAngularResistance_(num("drag", 0, 100) / 25);
  body.setAllowsRotation_(spin > 0);

  g.gravity = cls("UIGravityBehavior").alloc().initWithItems_(g.items);
  g.gravity.setGravityDirection_([r.down[0] * r.strength, r.down[1] * r.strength]);
  g.animator.addBehavior_(walls);
  g.animator.addBehavior_(body);

  const mid = [0, 1].map(k => g.places.reduce((sum, p) => sum + p[k], 0) / g.places.length);
  const power = num("power", 0, 300) / 100;
  g.items.forEach((item, i) => {
    const chance = Math.random() * 2 - 1;
    if (spin > 0) body.addAngularVelocity_forItem_(chance * spin * (burst ? 9 : 2.5), item);
    if (!burst) return;
    let dx = g.places[i][0] - mid[0], dy = g.places[i][1] - mid[1], far = Math.hypot(dx, dy);
    if (far < 1) { dx = chance; dy = -1; far = Math.hypot(dx, dy); }
    const speed = power * (900 + 300 * chance);
    body.addLinearVelocity_forItem_([dx / far * speed, dy / far * speed - 250 * power], item);
  });
  g.animator.addBehavior_(g.gravity);
}
function begin(why) {
  if (run || !enabled || !find()) return;
  const inControlCenter = controlCenterOpen();
  if (inControlCenter ? !pref("controlcenter") : !homeShown() || busy()) return;

  const iconView = cls("SBIconView");
  const page = inControlCenter ? null : root.currentIconListView();
  const r = { inControlCenter, page, groups: [], fromDock: null, ticks: 0, started: now(), last: now(), returning: false, down: [0, 1] };
  for (const list of grids(inControlCenter)) {
    const g = { list, items: [], places: [] };
    for (const v of iconViewsOf(list)) {
      if (!v.isKindOfClass_(iconView) || v.isHidden() || (!inControlCenter && !pref("widgets") && isWidget(v))) continue;
      g.items.push(v); g.places.push(v.center());
    }
    const isPage = page && list.isEqual_(page);
    if (isPage && pref("dock") && dock && dockList) dockOut(list, Object.assign(g, { owner: r }));
    if (g.items.length) r.groups.push(g);
  }
  if (!r.groups.length) { log("nothing to drop here"); return; }

  run = r;                        // from here on, putBack() can undo everything
  if (pref("tilt")) { startTilt(); r.down = readTilt() || r.down; }
  r.strength = num("gravity", 0, 300) / 100;
  let count = 0;
  for (const g of r.groups) { addPhysics(r, g, !!page && g.list.isEqual_(page)); count += g.items.length; }

  r.stopClock = every(0.15, () => {
    try { tick(); } catch (e) { log("tick:", String(e)); end(false); }
  });
  log(why + ": " + count + " items in " + r.groups.length + " grids");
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
  if (run || typeof newClass !== "function" || !find()) return;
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
every(30, gesture);
log("Gravitation JS 0.2.0");
