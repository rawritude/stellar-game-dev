import assert from 'node:assert/strict';
import { SoundEngine, BgmEngine, JuiceEngine, easeOutBack, idleBounce } from './index.ts';

// 1. SoundEngine graceful fallback in headless Node (no AudioContext)
const sfx = new SoundEngine();
assert.equal(sfx.isAvailable, false, 'AudioContext should be unavailable in Node');
assert.equal(sfx.muted, false);
assert.equal(sfx.toggleMute(), true);
assert.equal(sfx.toggleMute(), false);

sfx.volume = 1.8;
assert.equal(sfx.volume, 1, 'volume should clamp to 1');
sfx.volume = -0.5;
assert.equal(sfx.volume, 0, 'volume should clamp to 0');
sfx.volume = 0.7;

assert.equal(sfx.unlock(), false);
sfx.playClick();
sfx.playClaimKeep();
sfx.playRecruit();
sfx.playUpgrade();
sfx.playZkForge();
sfx.playScoutPing();
sfx.playMarchLaunch();
sfx.playRiftSpawn();
sfx.playBattleResult(true);
sfx.playBattleResult(false);
sfx.playLootBurst();
sfx.playTrapSpring();
sfx.dispose();

// 2. Easing helpers math
assert.equal(easeOutBack(0), 0);
assert.ok(Math.abs(easeOutBack(1) - 1) < 1e-9, 'easeOutBack(1) === 1');
assert.ok(easeOutBack(0.5) > 1, 'easeOutBack should overshoot past 1');
assert.equal(easeOutBack(-2), 0);
assert.equal(easeOutBack(3), 1);

for (let t = 0; t <= 2000; t += 73) {
  const b = idleBounce(t, 0.5);
  assert.ok(b >= 0 && b <= 1, `idleBounce out of [0,1]: ${b}`);
}

// 3. JuiceEngine popups, bursts, shake, update & render lifecycle
const juice = new JuiceEngine();
assert.equal(juice.easeOutBack(1), 1);
assert.ok(juice.idleBounce(0) >= 0 && juice.idleBounce(0) <= 1);

juice.spawnPopup(120, 80, '+45 GLD', '#facc15');
juice.spawnPopup(140, 60, 'ZK SEALED!', '#2dd4bf');

const kinds = ['coins', 'rift', 'clash', 'zk', 'confetti'];
for (const kind of kinds) {
  juice.spawnBurst(100, 100, kind, 6);
}
assert.equal(juice.particles.length, 30);
assert.equal(juice.popups.length, 2);
assert.equal(juice.activeCount, 32);

juice.triggerShake(8, 250);
juice.update(50);
const shake = juice.getShakeOffset();
assert.ok(Number.isFinite(shake.x) && Number.isFinite(shake.y));
assert.ok(Math.abs(shake.x) > 0 || Math.abs(shake.y) > 0, 'shake should be active at 50ms');

// Minimal Canvas 2D mock verifying save/restore balance and draw calls
let saveDepth = 0;
let drawOps = 0;
const mockCtx = {
  globalAlpha: 1,
  fillStyle: '',
  strokeStyle: '',
  lineWidth: 1,
  lineJoin: 'round',
  font: '',
  textAlign: 'center',
  textBaseline: 'middle',
  save() { saveDepth += 1; },
  restore() { saveDepth -= 1; },
  translate() {},
  rotate() {},
  scale() {},
  beginPath() {},
  closePath() {},
  moveTo() {},
  lineTo() {},
  arc() {},
  ellipse() {},
  fill() { drawOps += 1; },
  stroke() { drawOps += 1; },
  fillRect() { drawOps += 1; },
  strokeText() { drawOps += 1; },
  fillText() { drawOps += 1; },
};

juice.render(mockCtx);
assert.equal(saveDepth, 0, 'ctx.save()/restore() must be balanced');
assert.ok(drawOps > 30, `expected >30 draw ops, got ${drawOps}`);

// Advance until everything expires and shake settles
for (let i = 0; i < 40; i++) {
  juice.update(60);
}
assert.equal(juice.activeCount, 0, 'all particles and popups should expire cleanly');
assert.deepEqual(juice.getShakeOffset(), { x: 0, y: 0 }, 'shake should settle to zero');

// 4. BgmEngine graceful fallback in headless Node (no AudioContext)
const bgm = new BgmEngine();
assert.equal(bgm.isAvailable, false, 'BGM AudioContext should be unavailable in Node');
assert.equal(bgm.isPlaying, false);
assert.ok(Math.abs(bgm.volume - 0.11) < 1e-9, 'default BGM volume should be 0.11');
bgm.setVolume(2.0);
assert.equal(bgm.volume, 1, 'BGM volume should clamp to 1');
bgm.setVolume(-0.2);
assert.equal(bgm.volume, 0, 'BGM volume should clamp to 0');
bgm.setVolume(0.11);
assert.equal(bgm.start(), false, 'start() should return false without AudioContext');
assert.equal(bgm.isPlaying, false);
assert.equal(bgm.toggle(), false, 'toggle() should return false without AudioContext');
bgm.stop();
bgm.dispose();

console.log('game-juice smoke test passed:', {
  soundMethodsChecked: 12,
  bgmMethodsChecked: 5,
  burstKindsChecked: kinds.length,
  drawOpsVerified: drawOps,
});
