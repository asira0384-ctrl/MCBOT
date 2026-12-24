'use strict';
const blockTactics = require('../../model/combat/block-tactics');
const {
  Vec3
} = require('vec3');
const {
  norm,
  key,
  solid
} = require('../shared/util');
const equipment = require('../../model/inventory/equipment/equipment');
const {
  nearestEnemy,
  lineOfSight
} = require('../bedrock/actors');
const {
  Travel
} = require('../../model/movement/navigation/travel');
const {Battle,apple}=require('../../model/combat/defense/battle');
const defaults = {
  velocity: false,
  velocityHorizontal: 0,
  velocityVertical: 0,
  lavaWalk: true,
  lavaSpeed: .24,
  gear: true,
  autototem: true,
  autoslot: true,
  heal: true,
  healHearts: 8,
  killaura: false,
  crystalaura: false,
  ...require('../../model/combat/crystalaura/chain').defaults,
  pistoncrystal: false,
  jetpack: false,
  range: 5,
  chaseRange: 30,
  autolog: true,
  logHearts: 4,
  anticrystal: false,
  burrowDepth: .55,
  flyHorizontal: 1.5,
  flyVertical: .7,
  chaseSpeed: .27,
  flightClearance: 1,
  straightTimer: .24,
  crystalPredict: 10,
  crystalInstantReplace: true,
  crystalPlaceRange: 8,
  crystalSwap: 'Silent',
  crystalSync: 'Off',
  crystalPostDelay: 2,
  attackDelay: 75,
  kaCps: 0,
  kaIgnoreIframes: false,
  crystalPredictAttack: false,
  crystalPlaceDelay: 50,
  crystalBreakDelay: 25,
  attackAll: false,
  assist: true,
  feettrap: false,
  obsidianFarm: false,
  blockReach: 5,
  logOnlyEmptyTotem: true,
  logMode: 'empty-health',
  logAbsorption: false,
  noSlow: true,
  eatSpeed: .12,
  eatStop: true
};
class Runtime {
  constructor(worker) {
    this.worker = worker;
    this.bot = worker.bot;
    this.bot.desktopChatQueue = worker.state.desktopChatQueue || {};
    this.manager = worker.manager;
    this.config = worker.state.runtime = Object.assign({}, defaults, worker.state.runtime);
    this.travel = new Travel(this);
    // Movement counters for Export Debug (why it stopped, goal, replans, stuck).
    this.movementDebug = {collisions:0,standoff:null};
    this.safety = new(require('../../model/movement/navigation/safety').WaterSafety)(this);
    this.busy = false;
    this.paused = !!worker.state.runtimePaused;
    this.dirty = false;
    this.receiving = false;
    this.attacks = 0;
    this.totemsUsed = 0;
    this.lastAttack = 0;
    this.lastHeal = 0;
    this.lastStrength = 0;
    this.processedBoxes = new Set();
    this.events = [];
    this.target = null;
    this.lastError = '';
    if (!worker.state.combatRevision) {
      this.config.autolog = true;
      this.config.logHearts = 4;
      this.config.healHearts = 8;
      worker.state.combatRevision = 26;
    }
    if ((worker.state.tacticsRevision || 0) < 37) {
      this.config.range = 5;
      this.config.chaseRange = Math.max(30, this.config.chaseRange);
      this.config.logOnlyEmptyTotem = true;
      this.config.crystalPlaceDelay = Math.min(100, this.config.crystalPlaceDelay);
      this.config.crystalBreakDelay = Math.min(50, this.config.crystalBreakDelay);
      worker.state.tacticsRevision = 37;
    }
    if ((worker.state.tacticsRevision || 0) < 38) {
      // Config may have been imported while the worker was offline, before
      // the initial migration. Preserve an explicit interval, including zero.
      if (!Number.isFinite(this.config.attackDelay) || this.config.attackDelay < 0 ||
          this.config.attackDelay > 1000) this.config.attackDelay = defaults.attackDelay;
      this.config.crystalPlaceDelay = Math.min(50, this.config.crystalPlaceDelay);
      this.config.crystalBreakDelay = Math.min(25, this.config.crystalBreakDelay);
      this.config.noSlow = true;
      this.config.eatSpeed ??= .12;
      worker.state.tacticsRevision = 38;
    }
    if (Object.hasOwn(this.config, 'attackall')) {
      this.config.attackAll = !!this.config.attackall;
      delete this.config.attackall;
    }
    if (require('./realms').isIgn(this)) this.config.anticrystal = false;
    this.bot.pistonWireOpposite = worker.state.pistonWireEncoding === 'opposite';
    if (['look', 'opposite'].includes(worker.state.pistonFacingMode)) this.bot.pistonFacingMode = worker.state.pistonFacingMode;
    this.telemetry = new(require('../../model/combat/targeting/tactics').Telemetry)(this.bot);
    this.restock = new(require('../../model/inventory/supply/restock').Restock)(this);
    this.crystals = new(require('../../model/combat/crystalaura/combat').CrystalCombat)(this);
    this.debug = new(require('../diagnostics/debug').DebugRecorder)(this);
    this.autoLog = new(require('../../model/combat/defense/auto-log').AutoLog)(this);
    this.ignActions = new(require('../../model/server/actions/ign-actions').IgnActions)(this);
    this.follower = new(require('../../model/movement/follow/follow').TrailFollower)(this);
    this.selfDefense = new(require('../../model/combat/defense/self-defense').SelfDefense)(this);
    this.holePosition = new(require('../../model/movement/navigation/hole-position').HolePosition)(this);
    this.shieldSwap = new(require('../../model/combat/defense/shield-swap').ShieldSwap)(this);
    this.urgentTotem = new(require('../../model/inventory/equipment/urgent-totem').UrgentTotem)(this);
    this.tactics=new Battle(this);
    this.botListeners=[];
    for(const event of ['dimensionChanged','spawn','death'])this.listen(event,()=>this.tactics.reset(event));
    this.onEquipment = () => this.wakeEquipment();
    this.listen('inventorySnapshot', this.onEquipment);
    this.listen('totemUsed', this.onEquipment);
    this.listen('totemUsed',()=>{
      this.tactics.lastPop=Date.now();this.tactics.lastSense=0;
      this.tactics.log('totem','pop_observed',{predicted:this.tactics.report.input?.predictedPop??null,health:this.bot.health});
    });
    this.listen('inventory', (_, item) => {
      if (item && equipment.wanted(this.bot.name(item))) {
        this.dirty = true;
        this.wakeEquipment();
      }
    });
    this.listen('health', () => {
      this.tactics.sample();
      if (this.bot.health > this.config.healHearts * 2) this.healLatch = null;
      if (this.needsFood()) {
        if (this.worker.running) {
          this.resumeMining = true;
          this.worker.stop();
        }
        this.startUse('体力回復', apple(this.bot));
      }
      queueMicrotask(() => {
        if (!this.destroyed) this.tick().catch(e => this.noticeOnce(e.message));
      });
    });
    this.listen('totemUsed', () => {
      this.totemsUsed++;
      if (this.worker.running) {
        this.resumeMining = true;
        this.worker.stop();
      }
      this.wakeEquipment();
      this.notice('Totemが割れました。オフハンドを補充します');
    });
    this.listen('dimensionChanged', () => {
      this.combatAbort?.abort();
      this.consumeAbort?.abort();
    });
    this.listen('death', () => {
      this.combatAbort?.abort();
      this.consumeAbort?.abort();
      this.travel.stopFollowing();
      this.safety.cancel();
      this.abort?.abort();
      this.travel.cancel(false);
      this.receiving = false;
      this.target = null;
      if (worker.state.respawn) this.bot.requestRespawn();
      this.notice('死亡・自動リスポーン待ち');
    });
    this.listen('respawned', () => {
      this.safety.arm();
      this.dirty = true;
      this.telemetry.reset();
      if (this.worker.state.autoSupply && !(this.ignActions.enabled && this.ignActions.settings.autoKit)) this.restock.request('死亡後の1kit補充', 'kit', true);
      const p = this.bot.entity.position;
      this.notice(`リスポーンしました。座標: ${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)} / ${['現世','ネザー','エンド'][this.bot.dimensionId]||this.bot.dimensionId}。装備の補給待ちです`);
    });
    this.listen('collisionBlocked', () => {
      this.speedBlockedUntil = Date.now() + 2000;
      if (this.protectAnti()) {
        this.travel.recoverAnti();
        this.noticeOnce('戦闘中のAntiを維持し、受信した足場と追尾経路を再確認中', false);
      } else {
        this.burrowBlockedUntil = Date.now() + 3000;
        // v0.3.33: `b` was undefined here. The ReferenceError reached the bot
        // 'error' handler, which stops the worker ("b is not defined").
        const b=this.bot;
        (this.movementDebug??={collisions:0,standoff:null}).collisions++;
        if(!b.connected||b.dead||b.ended||!b.entity)return;
    if(b.settling&&!this.travel.embed&&!this.travel.floorEscape){if(require('../bedrock/positions').grounding(b,'motion').support)b.settling=false;else{this.holePosition?.cancel();return;}}
    this.travel.recoverAnti?.(!this.paused);
        this.noticeOnce('ブロックとの重なりを検知。足場と位置補正を確認中', false);
      }
    });
    this.onHandAvailable = () => {
      if(this.crystals.obs.lastNotice!=null)this.expediteCombat(Date.now());
      if (this.pendingFood && !this.destroyed) {
        this.pendingFood = false;
        queueMicrotask(() => {
          if (this.needsFood()) this.startUse('体力回復', apple(this.bot));
        });
      }
      if (this.pendingStrengthUntil && !this.destroyed) queueMicrotask(()=>{
        if(this.pendingStrengthUntil<Date.now()){this.pendingStrengthUntil=0;return;}
        if(!this.paused&&!this.needsFood()&&!this.bot.urgentOffhandPending&&this.chooseTarget()){
          const item=equipment.strengthPotion(this.bot);
          if(item)this.startUse('力のポーション',item);
        }
      });
      if (this.dirty && !this.destroyed) this.wakeEquipment();
    };
    this.listen('handAvailable', this.onHandAvailable);
    this.listen('forcedMove', () => {
      // v0.3.37: a reset to the position we already have moved nothing; it
      // must not stop the chase, abort combat or start the slowdown.
      if (this.bot.lastCorrection?.kind === 'reset-echo') { (this.travel.stats ??= {}).echoes = (this.travel.stats.echoes || 0) + 1; return; }
      this.holePosition?.cancel();
      this.targetCache=null;this.retreatGoal=null;this.postMelee=null;
      this.combatAbort?.abort();
      this.tactics.correction();this.travel.rollback();
      if(this.crystals){this.crystals.boost=null;this.crystals.boostRetryAt=this.travel.blockFlightUntil;}
      this.telemetry.reset();
      this.safety.invalidate();
    });
    this.onCombatActor = actor => {
      if(actor?.player){this.targetCache=null;this.emptyCombatUntil=0;}
      const ca=this.crystals;
      if(ca.boost&&/end(?:er)?_crystal/.test(actor?.name))this.expediteCombat(Date.now());
      else if(this.config.crystalaura && /end(?:er)?_crystal/.test(actor?.name) &&
          (ca.pendingCrystal || ca.pipeline.pending || ca.chain.sent.size || ca.chain.strike || ca.pendingBreak || ca.obs.lastNotice!=null)){
        this.expediteCombat(Date.now());
      } else this.wakeCombat();
    };
    this.listen('actorAdded', this.onCombatActor);
    this.listen('actorRemoved', this.onCombatActor);
    this.onActorUpdated = () => this.wakeCombat();
    this.listen('actorUpdated', this.onActorUpdated);
    this.listen('end', () => this.destroy());
    this.combatTimer = setInterval(() => this.wakeCombat(), 25);
    this.combatTimer.unref?.();
    this.motionTimer = setInterval(() => {
      const at = Date.now(),
        started = performance.now();
      this.loopTiming ??= {
        maxLagMs: 0
      };
      const lag = Math.max(0, at - (this.lastMotionAt || at) - 50);
      this.lastMotionAt = at;
      this.loopTiming.lagMs = lag;
      this.loopTiming.maxLagMs = Math.max(this.loopTiming.maxLagMs, lag);
      try {
        if(this.bot.kitActive)return;
        try{this.shieldSwap?.tick();}catch(error){(this.featureErrors??={}).ShieldSwap={at:Date.now(),message:error.message};}
        try{blockTactics.watchOwnHole(this);}catch(error){(this.featureErrors??={}).AutoFill={at:Date.now(),message:error.message};}
        require('../../model/combat/fast-crossbow').pulse(this);
        this.motionTick();
        this.applyInputSprint();
      } catch (e) {
        this.combatWaiting = '経路確認待ち: ' + e.message;
      } finally {
        this.loopTiming.motionMs = +(performance.now() - started).toFixed(2);
      }
    }, 50);
    this.motionTimer.unref?.();
    this.timer = setInterval(() => this.tick({parallelCombat:true}).catch(e => {
      if (e.code === 'PATH_WAIT') {
        this.lastError = e.message;
        this.travel.waiting = e.message + '（経路を再確認）';
        this.retryAt = Date.now() + 600;
        this.travel.groundPlan = null;
        this.bot.clearControlStates();
        this.noticeOnce(this.travel.waiting, false);
        return;
      }
      if (e.message !== this.lastError) {
        this.lastError = e.message;
        this.notice(e.message);
      }
      this.retryAt = Date.now() + 300;
      if (!this.bot.handUse && !this.bot.manualInventoryBusy) this.bot.closeContainer();
      if (this.travel.following) this.travel.following.plannedAt = 0;
      if (this.travel.flight) {
        this.travel.flight.paused = 'replan';
        this.travel.flight.retryAt = Date.now() + 500;
      }
    }), 100);
    this.timer.unref?.();
  }
  prioritize(feature, on = true) {
    this.resumeCleanup = false;
    this.resumeMining = false;
    this.postMelee = null;
    if(!on && ['crystalaura','pvp'].includes(feature)){
      this.crystals.pipeline.reset();
      this.crystals.pendingCrystal=this.crystals.pendingBreak=this.crystals.baseCache=null;
      this.crystals.strategy='disabled';
      this.crystals.obs.lastNotice=null;
    }
    if (!on && ['feettrap', 'pvp'].includes(feature)) {
      this.crystals.trapAbort?.abort();
      this.selfDefense.stop();
    }
    this.combatAbort?.abort();
    if(on&&feature==='follow'){require('../../model/movement/circle/circle').release(this);this.worker.stop();}
    this.latestFeature = feature;
    this.featureOrder ??= {};
    this.featureOrder[feature] = Date.now();
    this.abort?.abort();
    this.bot.closeContainer();
    if (!this.bot.handUse) this.bot.halt();
    else {
      this.bot.pathfinder?.stop();
      this.bot.clearControlStates();
    }
    this.retryAt = 0;
    this.featureErrors = {};
    this.lastError = '';
    this.paused = false;
    this.worker.state.runtimePaused = false;
    this.dirty = true;
    if (on && ['killaura', 'crystalaura', 'pistoncrystal', 'pvp'].includes(feature)) {
      this.pendingMove = null;
      this.travel.cancel(false, {
        preserveAnti: this.config.anticrystal
      });
      this.worker.stop();
    }
    if (feature === 'jetpack' && !on) {
      this.crystals.boost = null;
      if (this.travel.flight?.jetpack) this.travel.cancel(false, {
        preserveAnti: true
      });
    }
    if (feature === 'anticrystal' && !on) {
      this.travel.unbury();
      this.burrowBlockedUntil = Date.now() + 2000;
    };
  }
  async ensureLavaProtection(signal) {
    const effect = this.bot.effects.get(12);
    if (effect && (effect.expires || 0) > Date.now() + 8000) return true;
    if (this.config.lavaWalk === false || !this.bot.find('enchanted_golden_apple')) return false;
    const task = this.startUse('マグマ対策', this.bot.find('enchanted_golden_apple'));
    if (task) await task;
    if (signal?.aborted) throw Error('停止しました');
    return (this.bot.effects.get(12)?.expires || 0) > Date.now() + 8000;
  }
  startUse(kind, item) {
    if(!item)return null;
    if(kind==='力のポーション'){
      // v0.3.43: every caller (pending retry, manager command, combat) checks
      // the active effect, not only the combat path.
      const active=this.bot.effects?.get(5);
      if(active&&active.expires>Date.now()+1000){if(this.tactics)this.tactics.report.potion='effect_active';return null;}
      if(this.tactics&&!this.tactics.potion())return null;
      if(this.needsFood()||this.consumeTask||this.bot.actionHandBusy||this.bot.pendingStackRequest||this.bot.urgentOffhandPending){
        this.pendingStrengthUntil=Date.now()+2000;
        return null;
      }
      this.pendingStrengthUntil=0;
    }
    if (kind==='力のポーション'&&(this.travel.defenseLocked?.()||this.crystals.boost||this.selfDefense.task||this.selfAnvilBusy)){
      this.tactics.report.potion='defense_or_launch';return null;
    }
    if (this.bot.manualInventoryBusy || this.bot.urgentOffhandPending && kind !== '体力回復') return null;
    if (this.consumeTask || this.bot.handUse || this.pearlEscapeTask) return this.consumeTask;
    if (kind === '体力回復' && this.bot.urgentOffhandPending) {
      this.offhandBeforeFoodAt ??= Date.now();
      if (Date.now() - this.offhandBeforeFoodAt < 650) {
        this.pendingFood = true;
        return null;
      }
    } else if (kind === '体力回復') this.offhandBeforeFoodAt = null;
    if (kind === '体力回復' && this.healLatch && !this.needsFood()) return null;
    if (kind === '力のポーション' && (this.bot.actionHandBusy || this.bot.pendingStackRequest)) return null;
    const error = this.featureErrors?.[kind];
    if (error?.retryAt > Date.now()) return null;
    // Finish/cancel an in-flight placement before selecting food; two concurrent
    // equip continuations can otherwise replace the apple just after click_air.
    this.combatAbort?.abort();
    this.crystals.trapAbort?.abort();
    if (kind === '体力回復') {
      if (this.config.eatStop !== false) this.worker.mobAura?.controller?.abort();
      this.bot.urgentFoodPending = true;
      if (this.worker.running) {
        this.resumeMining = true;
        this.worker.stop();
      } else if (this.worker.cleanupRequested) {
        this.resumeCleanup = true;
        this.worker.stop();
      }
      this.abort?.abort();
    }
    if (this.bot.actionHandBusy) {
      if (kind === '体力回復') this.pendingFood = true;
      return null;
    }
    this.consumeKind=kind;
    const previousUse=this.bot.lastItemUse;
    let outcome='failed';
    const controller = this.consumeAbort = new AbortController();
    this.consumeTask = (async () => {
      try {
        await (['体力回復', 'マグマ対策'].includes(kind) ? this.bot.eat(controller.signal,item) : this.bot.drink(item, controller.signal));
        outcome=controller.signal.aborted?'aborted':'confirmed';
        if(controller.signal.aborted)return;
        if (kind === '体力回復') {
          this.lastHeal = Date.now();
          this.healLatch = {
            at: this.lastHeal,
            health: this.bot.health
          };
        } else if (kind === 'マグマ対策') this.lastLavaApple = Date.now();
        else this.lastStrength = Date.now();
        delete this.featureErrors?.[kind];
        this.dirty = true;
        this.noticeOnce(kind + 'をサーバー更新で確認しました');
      } catch (e) {
        if (!controller.signal.aborted) {
          this.featureErrors ??= {};
          this.featureErrors[kind] = {
            message: e.message,
            at: Date.now(),
            retryAt: Date.now() + (kind==='力のポーション'?10000:700)
          };
          this.noticeOnce(kind + ': ' + e.message, false);
        }
      } finally {
        this.consumeTask = null;this.consumeKind=null;
        this.consumeAbort = null;
        try{this.tactics?.afterConsume(kind,controller.signal.aborted?'aborted':outcome,previousUse!==this.bot.lastItemUse);this.noteConsume?.(kind);}catch{}
        this.emptyCombatUntil=0;queueMicrotask(()=>this.wakeCombat());
        this.bot.urgentFoodPending = false;
        this.bot.emit('handAvailable');
      }
    })();
    return this.consumeTask;
  }
  needsFood() {
    const b = this.bot;
    if (!this.config.heal || this.paused || !b.connected || b.dead || !(b.health > 0 && (b.health <= this.config.healHearts * 2||this.tactics?.wantFood())) || !apple(b)) return false;
    const last = this.healLatch;
    if (!last) return true;
    const elapsed = Date.now() - last.at;
    if (elapsed < 2500) return false;
    // Rearm after fresh damage, or after the server's regeneration expires.
    const regeneration = b.effects?.get(10);
    return b.health < last.health || (!regeneration || regeneration.expires <= Date.now()) && elapsed >= 5000;
  }
  paOwnsHand(enemy = this.target) {
    return !!(this.pistonExclusive || this.crystals.piston && this.crystals.pistonReady() && this.crystals.active(enemy));
  }
  protectAnti() {
    return !require('./realms').isIgn(this) && !!(this.config.anticrystal && !this.paused && !this.travel.route && !this.pendingMove && this.canFight() && (this.target && require('../../model/combat/targeting/tactics').eligible(this, this.target) || Date.now() - (this.engagedAt || 0) < 3000));
  }
  canFight() {
    return !this.circle && !!(this.config.killaura || this.config.crystalaura || this.config.pistoncrystal || this.config.jetpack || this.config.feettrap || blockTactics.modules.some(name => blockTactics.enabled(this, name)));
  }
  chooseTarget(range = this.config.jetpack ? 48 : this.config.chaseRange) {
    const now = Date.now(), cache = this.targetCache;
    // An actor can arrive before player_list supplies its XUID. Never
    // cache a negative lookup over the next identity update.
    if (cache?.value && cache.range===range && now-cache.at<100 &&
        this.bot.actors.get(String(cache.value.id))===cache.value &&
        this.bot.entity.position.distanceTo(cache.value.position)<=range &&
        require('../../model/combat/targeting/tactics').eligible(this,cache.value)) return cache.value;
    const value = require('../../model/combat/targeting/tactics').target(this, range);
    this.targetCache = { range, at: now, value };
    return value;
  }
  followingOwnsMovement() {
    return !!(this.follower?.config.enabled && !['killaura', 'crystalaura', 'pistoncrystal', 'pvp'].includes(this.latestFeature));
  }
  // v0.3.43: null when a forward sprint is (or stays) possible this tick,
  // otherwise the reason. Used by movement speed caps before the sprint
  // flag itself is updated in applyInputSprint.
  // v0.3.43: KA without any hurt notice for 12 attacks in a row, on a target
  // that neither moves nor hurts the bot (spawn protection, a ghost actor), is
  // skipped for 20 s instead of being attacked every 1.25 s indefinitely.
  noteMeleeResult(id,hit){
    id=String(id);const now=Date.now(),m=this.meleeMisses??=new Map();
    if(hit){m.delete(id);this.unhittable?.delete(id);return;}
    const a=this.bot.actors.get(id),row=m.get(id)||{misses:0,since:now,pos:a?.position?.clone?.()};
    row.misses++;m.set(id,row);if(m.size>32)m.delete(m.keys().next().value);
    const moved=a?.position&&row.pos?a.position.distanceTo(row.pos)>.75:true;
    const hurtUs=now-(this.tactics?.lastHit??-Infinity)<10000;
    // v0.3.45: 12 misses alone happen within a second at 20 CPS while the
    // target is in its hurt window (Debug 153431: real players in holes were
    // skipped). Require 8 s without any hurt notice for that target as well.
    if(row.misses>=12&&now-row.since>=8000&&!moved&&!hurtUs){
      (this.unhittable??=new Map()).set(id,{until:now+20000,misses:row.misses,name:a?.name||null,at:now});
      (this.unhittableLog??=[]).push({at:now,id,name:a?.name||null,misses:row.misses});if(this.unhittableLog.length>8)this.unhittableLog.shift();
      m.delete(id);this.targetCache=null;if(String(this.target?.id)===id)this.target=null;
    }else if(moved||hurtUs){row.misses=Math.min(row.misses,6);row.pos=a?.position?.clone?.();row.since=now;}
  }
  sprintPossible(){
    const b=this.bot,c=b.controlState||{};
    const {isInWater,isInLava}=require('../../vendor/bedrockflayer/lib/physics/collision');
    const grounded=!!b.entity?.onGround;
    if(this.worker.state.desktopSettings?.Speed?.['Input Sprint']===false)return 'input_sprint_setting_off';
    if(!(this.config.chaseSpeed>0))return 'speed_off';
    if(!grounded&&!this.inputSprintOwned)return 'airborne_not_sprinting';
    if(b.handUse)return 'item_use';
    if(b.shieldSneaking||c.sneak)return 'sneaking';
    if(Number.isFinite(b.food)&&b.food<=6)return 'food_6_or_less';
    if(b.entity&&(isInWater(b,b.entity)||isInLava(b,b.entity)))return 'liquid';
    if(this.travel.flight||b.gliding)return 'flight';
    return null;
  }
  applyInputSprint() {
    const b=this.bot, c=b.controlState;
    if(!c)return;
    const {isInWater,isInLava}=require('../../vendor/bedrockflayer/lib/physics/collision');
    // v0.3.43: a sprint continues through a jump or a drop (vanilla); only
    // starting one needs the ground. Stopping it in the air while still moving
    // at sprint speed was answered with position corrections on HoleSnap /
    // TargetTP routes with steps (Debug: corrections with sprint:false).
    const grounded=!!b.entity?.onGround,keepAirborne=!grounded&&!!this.inputSprintOwned&&!!c.forward;
    const active=!!(this.config.chaseSpeed>0&&this.worker.state.desktopSettings?.Speed?.['Input Sprint']!==false&&
      !this.paused&&b.connected&&!b.dead&&!b.pilotApply&&(grounded||keepAirborne)&&!isInWater(b,b.entity)&&
      !isInLava(b,b.entity)&&!b.gliding&&!this.travel.flight&&!b.handUse&&!b.shieldSneaking&&!c.sneak&&c.forward&&!c.back&&
      // Bedrock allows sprinting only above 6 hunger points.
      !(Number.isFinite(b.food)&&b.food<=6));
    // v0.3.37: why sprint is off, for Debug (moving at sprint speed without
    // sprint is reverted by the server; the engine now caps it at walking).
    if(!active&&c.forward){const ds=this.worker.state.desktopSettings?.Speed;this.sprintBlockedBy=ds?.['Input Sprint']===false?'input_sprint_setting_off':!b.entity?.onGround?'airborne_not_sprinting':b.handUse?'item_use':b.shieldSneaking||c.sneak?'sneaking':Number.isFinite(b.food)&&b.food<=6?'food_6_or_less':isInWater(b,b.entity)||isInLava(b,b.entity)?'liquid':this.travel.flight||b.gliding?'flight':c.back?'moving_back':'other';this.sprintBlockedCount=(this.sprintBlockedCount||0)+1;}
    else if(active)this.sprintBlockedBy=null;
    if(active&&!c.sprint){b.setControlState('sprint',true);this.inputSprintOwned=true;}
    if(!active&&this.inputSprintOwned){b.setControlState('sprint',false);this.inputSprintOwned=false;}
  }
  chainHold(enemy=this.target) {
    if (!this.config.crystalaura || !this.config.chain || !enemy || this.crystals.piston ||
        this.crystals.boost || this.bot.urgentOffhandPending || this.bot.handUse) return false;
    const chain=this.crystals.chain;
    if (!require('../../model/movement/navigation/hole-position').hardHole(this.bot,this.bot.entity.position.floored())) return false;
    if(!this.crystalMayReach(enemy))return false;
    if (chain.strike && chain.strike.until>Date.now() && chain.strike.target===String(enemy.id)) return true;
    const p=chain.plan;
    if(p && p.target===String(enemy.id) && p.origin.distanceTo(enemy.position)<.45 && Date.now()-p.created<100)return true;
    return !!this.crystals.preparePlan(enemy);
  }
  crystalMayReach(enemy){
    if(!this.config.crystalaura||!enemy?.position)return false;
    const c=this.config,breakRange=c.crystalBreakRange??c.blockReach??5;
    const triggerRange=Math.min(breakRange,c.chainTriggerRange??3.74);
    const reach=c.chain?Math.max(breakRange,triggerRange+(c.chainRange??3.07)):breakRange;
    return this.bot.entity.position.distanceTo(enemy.position)<=reach+4;
  }
  // v0.3.35: one debounced pursuit decision (R5 spec). Chase starts only
  // after "no usable attack path" has held 250 ms, and stops only after a
  // path has been usable for 400 ms, so a target stepping in and out of range
  // no longer flips the movement goal every tick. CA that makes no progress
  // for 3 s while KA is on hands over to pursuit (stalled).
  attackPathUsable(enemy){
    if(!enemy?.position)return false;
    const melee=this.meleeMayReach(enemy);
    const crystals=!!this.config.crystalaura&&!!this.bot.find?.('end_crystal')&&this.crystalMayReach(enemy)&&this.canSeeEnemy(enemy);
    return melee||crystals||(this.config.chain&&this.chainHold?.(enemy));
  }
  chaseNeeded(enemy=this.target){
    const now=Date.now(),st=this.chaseState??={active:false,since:now,pending:null,stalled:false};
    if(!enemy?.position){st.active=false;st.pending=null;st.stalled=false;st.target=null;return false;}
    const target=[this.bot.worldGeneration,this.bot.dimensionId,String(enemy.id)].join('/');
    if(st.target!==target){
      st.active=false;st.pending=null;
      st.started=st.target===undefined?(this.engagedAt||now):now;
      st.target=target;
    }
    const usable=this.attackPathUsable(enemy);
    // engagedAt is a heartbeat for assist and logging. It is refreshed every
    // motion tick, even when no action has succeeded for several seconds.
    const ca=this.crystals;
    st.idleMs=now-Math.max(st.started,this.lastAttack||0,ca?.lastProgressAt||0);
    st.stalled=!!(this.config.killaura&&this.config.crystalaura&&st.idleMs>=3000&&
      !this.meleeMayReach(enemy)&&!this.needsFood?.()&&!this.bot.handUse&&!this.bot.urgentOffhandPending&&
      !ca?.piston&&!ca?.boost&&!this.selfDefense?.task);
    const want=!usable||st.stalled;
    if(want===st.active){st.pending=null;return st.active;}
    if(!st.pending||st.pending.value!==want)st.pending={value:want,at:now};
    if(now-st.pending.at>=(want?250:400)){st.active=want;st.since=now;st.pending=null;st.changes=(st.changes||0)+1;}
    return st.active;
  }
  meleeMayReach(enemy){
    return !!enemy&&!!this.config.killaura&&this.meleeDistance(enemy)<=this.config.range&&
      this.canSeeEnemy(enemy)&&!!this.combatSword();
  }
  holdCombatHole(enemy=this.target){
    if(this.chaseState?.active&&enemy&&(this.chaseState.stalled||!this.attackPathUsable(enemy)))return false;
    if(this.chainHold(enemy))return true;
    if(enemy && this.crystalMayReach(enemy) && !this.crystals.boost &&
       require('../../model/movement/navigation/hole-position').hardHole(this.bot,this.bot.entity.position.floored())){
      const ca=this.crystals;
      if(!this.config.chain&&(ca.pendingCrystal?.position.distanceTo(enemy.position)<=4||
         (ca.pendingBreak&&this.bot.actors.get(ca.pendingBreak.id)?.position.distanceTo(enemy.position)<=4)))return true;
      if(!this.config.chain && (this.bot.find('end_crystal') && ca.bestBase(enemy) ||
         [...this.bot.actors.values()].some(a=>/end(?:er)?_crystal/.test(a.name)&&
           a.position.distanceTo(enemy.position)<=4 && a.position.distanceTo(this.bot.entity.position)<=(this.config.crystalBreakRange??this.config.blockReach??5)
           && lineOfSight(this.bot,a.position.offset(0,.5,0)))))return true;
    }
    const cfg=this.worker.state.desktopSettings?.AutoHole;
    return (!enemy||this.meleeMayReach(enemy))&&!!cfg?.enabled&&cfg.HoleLock!==false&&require('../../model/movement/navigation/hole-position').hardHole(this.bot,this.selfDefense.pose().floored());
  }
  motionTick() {
    if(this.bot.kitActive)return;
    try{this.travel.sampleSpeed?.();}catch{}
    const b = this.bot;
    this.telemetry.sample();
    // Manual pilot owns the input while its lease is active.
    if (b.pilotApply || b.pilotHandAction || this.pendingMove || this.travel.elytra) return;
    if(b.settling&&!this.travel.embed&&!this.travel.floorEscape){if(require('../bedrock/positions').grounding(b,'motion').support)b.settling=false;else{this.holePosition?.cancel();return;}}
    this.travel.recoverAnti?.(!this.paused);
    if (this.manager?.circles) {
      const ring = require('../../model/movement/circle/circle');
      ring.refresh(this.manager, this.manager.realm(this.worker.id));
    }
    if (!b.connected || b.ended || b.dead || this.paused || this.safety.active || !b.entity) return;
    if (this.circle && !this.restock.running) {
      require('../../model/movement/circle/circle').drive(this);
      return;
    }
    if (this.restock.running) {
      this.travel.stopFollowing();
      return;
    }
    if (this.worker.running || this.worker.startRequested || this.worker.cleanupRequested && !this.travel.walking) return;
    if (this.travel.walking) {
      this.travel.driveStep(this.travel.walking);
      return;
    }
    const eating = b.handUse?.kind === 'food' || this.consumeTask && b.handUse?.kind === 'food';
    const healing = eating || this.needsFood();
    const features=this.worker.state?.desktopSettings||{};
    const positionEnabled=features.WallHold?.enabled||features.TacticalStep?.enabled||features.AutoHole?.enabled;
    const enemy = (this.canFight()||positionEnabled) && !this.travel.route ? this.chooseTarget() : null;
    if(this.travel.escaping||this.travel.anvilExit?.jumping){
      this.tactics?.sense(enemy,Date.now());
      if(this.needsFood()&&!this.consumeTask&&!b.mining&&!b.actionHandBusy)this.startUse('体力回復',apple(b));
    }
    if(this.travel.continueEscape?.())return;
    if(this.travel.anvilExit?.jumping){this.noteMovementOwner('anvil_jump');return;}
    if(!this.travel.route&&!this.followingOwnsMovement()&&!this.paOwnsHand(enemy)&&
       (enemy||this.tactics?.active||this.tactics?.cautious()||features.HoleSnap?.enabled||features.TargetTP?.enabled)){
      if(this.tactics?.tick(enemy||((features.TargetTP?.enabled||features.HoleSnap?.enabled)?this.chooseTarget():null)))return;
    }
    if (positionEnabled&&!healing&&!this.followingOwnsMovement()&&!this.paOwnsHand(enemy)) {
      const pursue=!!enemy&&this.canFight()&&this.chaseNeeded(enemy)&&!this.holdCombatHole(enemy);
      if(this.holePosition.motion(enemy,{pursue})){
        this.noteMovementOwner('position');
        if(enemy&&!this.combatBusy&&this.canFight()&&!this.holePosition.plan&&!this.postPlaceMode())this.meleeTick(enemy);
        return;
      }
    } else this.holePosition?.cancel();
    // EatStop stops combat. Keep a safe position or use an existing escape
    // route without selecting another item or moving toward the opponent.
    if (eating && this.config.eatStop!==false && !enemy) {
      // EatStop can end a combat chase, but must not erase unrelated movement.
      if(['chase','TargetTP','self-hole','retreat'].includes(this.travel.following?.kind))this.travel.stopFollowing();
      if(this.followingOwnsMovement())this.follower.tick();
      this.combatWaiting='食事中は戦闘を停止';
      return;
    }
    if (healing && enemy) {
      if (require('../../model/movement/navigation/hole-position').hardHole(b,b.entity.position.floored())) {
        this.travel.stopFollowing();
        this.retreatGoal=null;
        this.combatWaiting='安全なホールで回復中';
        return;
      }
      this.target = enemy;
      if (Date.now() - (this.retreatAt || 0) > 500 || !this.retreatGoal) {
        this.retreatGoal = require('../../model/combat/targeting/tactics').retreat(this, enemy);
        this.retreatAt = Date.now();
      }
      if (this.retreatGoal) this.travel.follow(this.retreatGoal, this.config.eatSpeed ?? .12, 'retreat', .5);
      else this.travel.stopFollowing();
      this.combatWaiting = 'Antiを維持・食事を優先して敵から後退';
      return;
    }
    if (this.followingOwnsMovement()) {
      this.follower.tick();
      return;
    }
    if (this.paOwnsHand(enemy)) {
      this.travel.stopFollowing();
      this.combatWaiting = 'PAを専用実行中・KAとCAを待機';
      return;
    }
    if (enemy) {
      this.target = enemy;
      this.engagedAt = Date.now();
      if (!this.combatBusy && !this.postPlaceMode()) this.meleeTick(enemy);
      if (this.selfDefense.motion(enemy)) return;
      this.updateCombatChase(enemy);
    } else if (this.travel.route && ['walk', 'dig'].includes(this.travel.route.mode) && this.travel.route.dimension === b.dimensionId) return;
    else if (!this.travel.route && this.follower.tick()) return;
    else if (this.travel.following) this.travel.stopFollowing();
  }

  // Export Debug: who drives movement, and how often ownership flips (a flip
  // every few ticks is the forward/back oscillation signature).
  noteMovementOwner(owner){
    const md=this.movementDebug??={collisions:0,standoff:null};
    const now=Date.now();
    if(md.owner!==owner){
      if(md.owner){md.ownerSwitches=(md.ownerSwitches||0)+1;(md.recentSwitches??=[]).push(now);}
      md.owner=owner;md.ownerSince=now;
    }
    if(md.recentSwitches)md.recentSwitches=md.recentSwitches.filter(t=>now-t<5000);
  }
  updateCombatChase(enemy){
    if(this.tactics?.active||this.tactics?.cautious()||this.travel.escaping||this.travel.flight?.combat)return;
    if(this.selfDefense?.ownsRoute?.()){
      this.noteMovementOwner('self-hole');
      return;
    }
    if(this.selfDefense?.adjust||this.selfDefense?.task||this.holePosition?.plan||this.holePosition?.ownsInput){
      this.noteMovementOwner(this.holePosition?.ownsInput?'position':'defense');
      return;
    }
    this.chaseNeeded(enemy);
    this.noteMovementOwner('chase');
    if(this.holdCombatHole(enemy)){
      this.travel.stopFollowing();
      this.travel.recordMovement?.('hold', 'reachable_from_hole',enemy.position);
      return;
    }
    // Standoff distance. Previously 0.7 blocks whenever melee could not reach,
    // which walked the bot into CrystalAura's 3-block self-safety zone (no base
    // could be used) and, when sight/reach toggled, made it walk in and out.
    const ka=this.meleeMayReach(enemy),ca=!!this.config.crystalaura&&!!this.bot.find?.('end_crystal');
    const caStandoff=Math.min(4,Math.max(3.4,(this.config.crystalPlaceRange??6)-2));
    const recovery=this.chaseState?.active&&this.chaseState.stalled;
    const desired=ka?this.config.range*.8:ca?(recovery?Math.min(caStandoff,Math.max(1,this.config.range*.8)):caStandoff):.7;
    const distance=this.bot.entity.position.distanceTo(enemy.position);
    const md=this.movementDebug??={collisions:0,standoff:null};
    const held=md.standoff?.holding&&md.standoff.target===String(enemy.id)&&md.standoff.desired===+desired.toFixed(2);
    // Hysteresis: once in position, resume only after the target moves 1 block further away.
    const resume=desired+(desired>.7?1:.3);
    md.standoff={target:String(enemy.id),desired:+desired.toFixed(2),distance:+distance.toFixed(2),holding:distance<=(held?resume:desired),by:ka?'killaura':ca?'crystalaura':'none'};
    const blockedClose=distance<=resume&&(recovery||this.chaseState?.active&&this.worker.state.desktopSettings?.AutoBreak?.enabled)&&!this.canSeeEnemy(enemy);
    if(held&&distance<=resume&&!blockedClose){
      this.travel.stopFollowing();
      this.travel.recordMovement?.('hold','standoff_hysteresis',enemy.position);
      return;
    }
    if(blockedClose){
      this.travel.startEnclosureEscape?.(enemy.position,.7);
      if(this.travel.escaping||this.travel.anvilExit?.jumping)return;
      this.travel.follow(enemy.position,this.config.chaseSpeed,'chase',.7);return;
    }
    this.travel.follow(enemy.position,this.config.chaseSpeed,'chase',desired);
  }

  wakeEquipment() {
    this.urgentTotem?.request();
    if (this.destroyed || this.equipmentWake) return;
    this.equipmentWake = setTimeout(() => {
      this.equipmentWake = null;
      this.equipmentPulse().catch(e => this.noticeOnce('装備: ' + e.message, false));
    }, 0);
    this.equipmentWake.unref?.();
  }
  async equipmentPulse() {
    const b = this.bot;
    if (this.equipmentBusy || this.destroyed || !b.connected || b.loggingOut || b.dead || b.manualInventoryBusy || b.handUse || b.urgentFoodPending || b.window || b.inventoryOpening || b.mining || b.actionHandBusy?.kind === 'mining' || this.restock.running) return;
    this.equipmentBusy = true;
    try {
      await this.maintenance('オフハンド装着', () => equipment.wear(b, {
        armor: false,
        totem: this.config.autototem
      }));
      if (this.dirty && !this.paOwnsHand() && !b.actionHandBusy && !b.handUse) {
        if (this.config.gear && Date.now() > (this.manualSlotsUntil || 0)) await this.maintenance('防具装着', () => equipment.wear(b, {
          armor: true,
          totem: this.config.autototem,
          elytra: !!this.travel.flight
        }));
        if (this.config.autoslot && !this.worker.running && Date.now() > (this.manualSlotsUntil || 0)) {
          await this.maintenance('AutoSlot', async () => {
            const complete = await equipment.autoSlots(b, undefined, {pistoncrystal: this.config.pistoncrystal});
            this.dirty = !complete;
            if (complete) this.lastSort = Date.now();
          });
        }
      }
    } finally {
      this.equipmentBusy = false;
    }
  }
  notice(text, game = true) {
    this.events.push({
      at: Date.now(),
      text: String(text).slice(0, 250)
    });
    this.events = this.events.slice(-12);
    this.manager.notice(this.worker.id, text, {
      game
    });
  }
  async maintenance(name, fn, signal) {
    this.featureErrors ??= {};
    const previous = this.featureErrors[name];
    if (previous?.retryAt > Date.now()) return false;
    const oldOperation = this.operation;
    this.operation = name;
    try {
      await fn();
      delete this.featureErrors[name];
      return true;
    } catch (e) {
      if (signal?.aborted) throw e;
      if (e.code === 'HAND_BUSY') return false;
      this.featureErrors[name] = {
        message: e.message,
        at: Date.now(),
        retryAt: Date.now() + (['Crystal/PA', 'Jetpack'].includes(name) ? 350 : name === 'オフハンド装着' ? 150 : name === 'AutoSlot' ? 250 : name === '防具装着' ? 500 : 5000)
      };
      if (!this.bot.handUse) this.bot.closeContainer();
      this.noticeOnce(`${name}: ${e.message}。この機能を再試行します`, false);
      return false;
    } finally {
      if (this.operation === name) this.operation = this.busy ? oldOperation : null;
    }
  }
  stop(cancelSafety = true) {
    this.worker.kitJob?.stop('Stopped');if(this.bowAbort){this.bowStopReason??='runtime_stop';this.bowAbort.abort();}
    this.resumeCleanup = false;
    this.resumeMining = false;
    this.selfDefense.stop();
    this.follower.stop();
    this.combatAbort?.abort();
    this.consumeAbort?.abort();
    this.travel.stopFollowing();
    if (cancelSafety) this.safety.cancel();
    this.pendingMove = null;
    this.paused = true;
    this.worker.state.runtimePaused = true;
    this.receiving = false;
    this.travel.cancel(false);
    this.abort?.abort();
    this.bot.closeContainer();
  }
  cancelWalk() {
    const pending = this.pendingMove?.[0] === 'walk';
    const active = this.travel.route?.mode === 'walk';
    if (!pending && !active) return false;
    if (pending) this.pendingMove = null;
    if (active) {
      this.abort?.abort();
      this.travel.cancel(false);
    }
    return true;
  }
  requestMove(...args) {
    this.resumeCleanup = false;
    this.resumeMining = false;
    require('../../model/movement/navigation/travel').validateGoal(...args);
    require('../../model/movement/circle/circle').release(this);
    this.combatAbort?.abort();
    this.abort?.abort();
    this.worker.stop();
    this.bot.closeContainer();
    this.latestFeature = 'travel';
    this.follower.stop();
    this.selfDefense.stop();
    this.pendingMove = args;
    this.receiving = false;
    this.paused = false;
    this.worker.state.runtimePaused = false;
    this.retryAt = 0;
    this.manager.store.save();
    this.notice('移動先を受け付けました。現在の操作を止めて移動します');
  }
  receive() {
    this.latestFeature = 'supply';
    this.worker.stop();
    this.stop(false);
    this.paused = false;
    this.worker.state.runtimePaused = false;
    this.retryAt = 0;
    this.processedBoxes.clear();
    this.receiving = true;
    this.receivedAt = Date.now();
    this.dirty = true;
    this.notice('装備・アイテム・シュルカー受け取り待ち。アイテムは受信直後に整理し、最後の受信から3秒で待機を終了します');
  }
  snapshot() {
    return {
      telemetry: this.telemetry.sample(),
      restock: this.restock.snapshot(),
      autoLog: this.autoLog.snapshot(),
      ignActions: this.ignActions.snapshot(),
      followingPlayer: this.follower.snapshot(),
      selfDefense: this.selfDefense.snapshot(),
      shieldSwap: this.shieldSwap.snapshot(),
      holePosition: this.holePosition.status,
      rollbackRecovery: {
        movementSpeedCap: this.travel.recovery?.until > Date.now() ? this.travel.recovery.speed : null,
        antiPaused: Date.now() < (this.burrowBlockedUntil || 0),
        speedPaused: Date.now() < (this.speedBlockedUntil || 0)
      },
      busy: this.busy,
      operation: this.operation || null,
      consumption: this.bot.handUse ? {
        ...this.bot.handUse
      } : null,
      lastItemUse: this.bot.lastItemUse || null,
      autoSlotPending: this.dirty,
      lastAutoSlotVerifiedAt: this.lastSort || null,
      latestFeature: this.latestFeature || null,
      lastError: this.lastError,
      featureErrors: this.featureErrors || {},
      pendingMove: this.pendingMove || null,
      waterSafety: this.safety.snapshot(),
      crystalCombat: this.crystals.snapshot(),
      inventoryMode: this.bot.inventoryMode,
      serverAuthoritativeInventory: this.bot.serverAuthoritativeInventory,
      paused: this.paused,
      combatWaiting: this.combatWaiting,
      target: this.target?.name || null,
      attacksSent: this.attacks,
      totemsUsed: this.totemsUsed,
      meleeState: this.meleeState,
      receiving: this.receiving,
      travel: this.travel.route ? {
        mode: this.travel.route.mode,
        dimension: this.travel.route.dimension,
        destination: this.travel.route.destination
      } : null,
      movement: this.travel.waiting,
      flight: !!this.travel.flight,
      burrowActive: !!this.travel.embed,
      config: this.config,
      offhand: this.bot.name(this.bot.offhand?.[0]),
      armor: (this.bot.armor || []).map(i => this.bot.name(i)),
      lastEvent: this.events.at(-1) || null
    };
  }
  async tick({parallelCombat=false}={}) {
    require('../../desktop/bridge/desktop-spam').tick(this);
    require('../../model/chat/delivery/lyrics').tick(this.bot);
    const b = this.bot,
      w = this.worker;
    if (!b.connected || b.ended || b.loggingOut || !b.entity) return;
    if (b.dead) {
      if (w.state.respawn) b.requestRespawn();
      return;
    }
    if (await this.autoLog.check()||b.kitActive) return;
    // A new config or inventory can become available between equipment pulses.
    // Do not await this transaction on the movement/maintenance lane.
    if(!this.paused&&!this.urgentTotem?.task&&!b.offhand?.[0])this.urgentTotem?.request(true);
    if (b.pilotApply || b.pilotHandAction) return;
    this.ignActions.tick();
    if (w.startRequested) {
      if (!this.busy && !w.busy && !w.controlBusy && b.terrainReady!==false && !b.pendingServerForm) {
        try {
          w.start();
        } catch (e) {
          w.startRequested = false;
          this.notice(e.message);
        }
      }
      return;
    }
    if (this.safety.update() || this.safety.active) return;
    const low = this.needsFood();
    if (!low && this.resumeCleanup && !this.consumeTask && !b.handUse) {
      this.resumeCleanup = false;
      w.cleanupRequested = true;
      w.mode = 'cleaning';
      return;
    }
    if (!low && this.resumeMining && !this.consumeTask && !b.handUse && !w.running) {
      this.resumeMining = false;
      w.startRequested = true;
      return;
    }
    if (low && w.running) {
      this.resumeMining = true;
      w.stop();
    }
    if (low && !this.paused && !this.travel.route && !w.running && !this.pearlEscapeTask && !this.consumeTask && w.state.desktopSettings?.PearlEscape?.enabled) {
      this.pearlEscapeTask = require('../../model/combat/defense/pearl-escape').escape(this, this.chooseTarget(12));
      try { await this.pearlEscapeTask; }
      catch (e) { this.noticeOnce('PearlEscape: ' + e.message, false); }
      finally { this.pearlEscapeTask = null; }
    }
    if (low && !this.paused && apple(b)) this.startUse('体力回復', apple(b));
    if (!low && !this.paused && !this.travel.route && !this.pendingMove) {if(parallelCombat)this.wakeCombat();else await this.combatPulse();}
    if (w.running || w.cleanupRequested && !low && !this.travel.route && !this.travel.flight) return;
    if (this.busy || Date.now() < (this.retryAt || 0)) return;
    if (low && w.running) {
      this.resumeMining = true;
      w.stop();
    }
    if (w.busy) return;
    if (this.pendingMove && (!low || !apple(b))) {
      const args = this.pendingMove;
      this.pendingMove = null;
      this.paused = false;
      this.travel.command(...args);
    }
    this.busy = true;
    w.controlBusy = true;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    b.operationSignal = signal;
    try {
      if (this.travel.recoverCollision && await this.travel.recoverCollision(signal)) return;
      if (low) w.mode = 'healing';
      if (low && apple(b) && Date.now() - this.lastHeal >= 800) this.startUse('体力回復', apple(b));
      if (low && !b.handUse && !b.urgentFoodPending) await this.maintenance('オフハンド装着', () => equipment.wear(b, {
        armor: false,
        totem: this.config.autototem
      }, signal), signal);
      if (low && apple(b)) {
        w.mode = 'healing';
        if (Date.now() - this.lastHeal >= 800) this.startUse('体力回復', apple(b));
      }
      if (low && !apple(b)) this.noticeOnce('回復用金リンゴがありません。指定座標への移動は続けます');
      if (w.mode === 'healing') w.mode = 'stopped';
      if (this.travel.flight?.paused === 'health') this.travel.flight.paused = false;
      this.restock.scan();
      if (!b.handUse && !this.travel.flight && await this.restock.tick(signal)) return;
      if (this.receiving) {
        this.operation = '装備・箱の受け取り';
        let handled = false;
        await this.maintenance('シュルカー補給', async () => {
          handled = await this.receiveBox(signal);
        }, signal);
        if (handled) this.dirty = true;
        if (Date.now() - Math.max(this.receivedAt, b.lastInventoryAt || 0) >= 3000) {
          this.receiving = false;
          this.notice('受け取りを終了しました');
        }
      }
      const tasks = [
        ['autototem', 'オフハンド装着', () => equipment.wear(b, {
          armor: false,
          totem: this.config.autototem
        }, signal)],
        ['gear', '防具装着', () => equipment.wear(b, {
          armor: this.config.gear && !this.travel.elytra && !this.elytraSurvey && Date.now() > (this.manualSlotsUntil || 0),
          totem: this.config.autototem,
          elytra: !!(this.travel.flight || this.travel.route?.mode === 'fly')
        }, signal)],
        ['autoslot', 'AutoSlot', async () => {
          if (this.config.autoslot && Date.now() > (this.manualSlotsUntil || 0) && (this.dirty || Date.now() - (this.lastSort || 0) > 5000) && b.list().some(i => equipment.wanted(i.name))) {
            const complete = await equipment.autoSlots(b, signal, {
              pistoncrystal: this.config.pistoncrystal
            });
            this.dirty = !complete;
            if (complete) this.lastSort = Date.now();
          }
        }]
      ].sort((a, c) => (this.featureOrder?.[c[0]] || 0) - (this.featureOrder?.[a[0]] || 0));
      for (const [, label, run] of tasks)
        if (!b.manualInventoryBusy && !b.handUse && !b.urgentFoodPending && !(this.paOwnsHand() && label !== 'オフハンド装着')) await this.maintenance(label, run, signal);
      if (!this.paused && !this.receiving && w.state.autoSupply && Date.now() - (this.lastSupplyScan || 0) > 3000) {
        this.lastSupplyScan = Date.now();
        this.restock.scan();
      }
      if (this.paused || this.circle) return;
      if (this.config.anticrystal && !b.handUse && !this.travel.route && !this.travel.flight && !this.travel.elytra && !this.elytraSurvey && !this.travel.embed && Date.now() > (this.burrowBlockedUntil || 0)) this.travel.bury(this.config.burrowDepth);

      const enemy = this.canFight() && !low ? this.chooseTarget() : null;
      this.target = enemy;
      if (enemy) this.engagedAt = Date.now();
      this.combatWaiting = low ? '敵から離れながら回復を優先' : enemy ? `敵: ${enemy.name}` : this.config.attackAll ? '30ブロック以内に攻撃対象がいません' : '登録した敵・援護対象が検知範囲にいません';
      if (enemy && !this.travel.route && !this.followingOwnsMovement()) return;
      if (await require('../../model/world/survey/survey').service(this,signal)) return;
      if (!this.travel.route && this.follower.config.enabled) {
        await this.follower.work(signal);
        return;
      }
      if (this.crystals.piston) await this.crystals.cleanup(signal);
      this.operation = this.travel.route ? '座標移動' : null;
      if (!this.config.anticrystal || this.travel.route) this.travel.unbury();
      b.setControlState('sneak', false);
      await this.travel.tick(signal);
      this.lastError = '';
    } catch (e) {
      if (!signal.aborted) throw e;
    } finally {
      if (b.operationSignal === signal) b.operationSignal = null;
      this.operation = null;
      this.busy = false;
      w.controlBusy = false;
    }
  }
  noticeOnce(text, game = true) {
    if (this.lastWarning === text && Date.now() - (this.lastWarningAt || 0) < 30000) return;
    this.lastWarning = text;
    this.lastWarningAt = Date.now();
    this.notice(text, game);
  }
  expediteCombat(at) {
    if (this.destroyed || this.paused) return;
    if (this.combatBusy) {
      this.crystals?.obs?.blockedBy('combat_busy');
      this.wakeAfterPulse = Math.min(this.wakeAfterPulse ?? Infinity,at);
      return;
    }
    if (this.combatWakeTimer && this.nextCombatAt<=at) return;
    clearTimeout(this.combatWakeTimer);
    this.combatWakeTimer=null;
    this.nextCombatAt=Math.min(this.nextCombatAt??at,at);
    this.wakeCombat();
  }
  wakeCombat() {
    if (this.destroyed || this.combatWakeTimer || this.combatBusy || !this.bot.connected || this.bot.dead || this.paused || this.worker.running || !this.canFight() || Date.now() < (this.emptyCombatUntil || 0)) return;
    this.combatWakeTimer = setTimeout(() => {
      this.combatWakeTimer = null;
      this.nextCombatAt = Date.now() + 25;
      this.combatPulse().catch(e => {
        if (e.code !== 'HAND_BUSY' && !this.destroyed) this.noticeOnce('戦闘: ' + e.message, false);
      });
    }, Math.max(0, (this.nextCombatAt || 0) - Date.now()));
    this.combatWakeTimer.unref?.();
  }
  async combatPulse() {
    const b = this.bot;
    const blocked=this.bowTask||this.bowWants?'fast_crossbow':this.worker.running||this.worker.startRequested||this.worker.cleanupRequested?'mining':
      this.combatBusy?'combat_busy':this.destroyed||!b.connected||b.ended||b.loggingOut||b.dead?'inactive':
      this.paused?'paused':this.safety.active?'safety':this.travel.route||this.pendingMove?'route':
      !this.canFight()?'combat_disabled':this.restock.running||this.receiving||b.manualInventoryBusy?'inventory':null;
    if(blocked){this.crystals?.obs?.blockedBy(blocked);return;}
    const low = this.needsFood();
    if (b.handUse || this.consumeTask || b.pilotApply || b.pilotHandAction){
      this.crystals.obs.blockedBy(b.handUse||this.consumeTask?'consuming':'manual');
      return;
    }
    // v0.3.43: wanting food used to stop the whole pulse even when eating
    // could not start (hand or inventory busy, failed use, latch). Start it
    // if possible; otherwise keep fighting defensively and record why.
    if (low) {
      const task=this.startUse('体力回復', apple(b));
      if (task || this.consumeTask || b.handUse) { this.crystals.obs.blockedBy('healing'); return; }
      this.healUnavailable={at:Date.now(),reason:b.urgentOffhandPending?'offhand_pending':b.actionHandBusy?'hand_busy':
        b.manualInventoryBusy?'inventory':this.featureErrors?.['体力回復']?.retryAt>Date.now()?'retry_after_failure':'not_started'};
    }
    if(this.travel.escaping||this.travel.anvilExit?.jumping){
      this.crystals.obs.blockedBy(this.travel.escaping?'escape':'recovery');return;
    }
    this.combatMode=low&&this.tactics?.combatMode()==='normal'?'defensive':this.tactics?.combatMode?.()||'normal';
    require('../../model/combat/crystalaura/safety').temporaryCap(this.config,
      this.combatMode==='normal'?null:this.combatMode==='defensive'?require('../../model/combat/defense/battle').DEFENSIVE_SELF:
      this.combatMode==='retreat'?Math.max(0,b.health+(b.absorption||0)-8):0);
    if(this.holePosition.plan&&!this.config.crystalaura&&!this.config.jetpack)return;
    const observations=this.crystals.obs;
    observations.pulseNotice();
    const enemy = this.chooseTarget();
    const cleanupAnvil = this.anvilSupport?.length && Date.now() > (this.nextAnvilCleanup || 0);
    if (!enemy && !cleanupAnvil && !(this.fillHole && blockTactics.enabled(this,'AutoFill'))) {
      this.emptyCombatUntil = Date.now() + 150;
      return;
    }
    b.lowPriorityHandBlockedUntil = Date.now() + 250;
    if (enemy) { this.target = enemy; this.engagedAt = Date.now(); }
    if (this.worker.running) this.worker.stop();
    if (this.travel.flight && !this.travel.flight.combat) {
      if (!this.travel.flight.landing && !this.travel.flight.paused) this.travel.cancel();
      return;
    }
    this.combatBusy = true;
    const controller = this.combatAbort = new AbortController();
    try {
      if (enemy) await this.combat(enemy, controller.signal);
      else if (cleanupAnvil) {
        this.nextAnvilCleanup = Date.now() + 1000;
        await blockTactics.cleanupAnvilSupport(this, controller.signal);
      } else await this.maintenance('AutoFill', () => blockTactics.fill(this, null, controller.signal), controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) throw e;
    } finally {
      this.combatBusy = false;
      if (this.combatAbort === controller) this.combatAbort = null;
      const due=this.wakeAfterPulse;
      this.wakeAfterPulse=null;
      if (due!=null && !controller.signal.aborted) this.expediteCombat(due);
    }
  }
  syncCombatHand(enemy){
    const b=this.bot;
    if(!enemy||this.bowTask||this.paused||b.actionHandBusy||b.handUse||b.urgentOffhandPending||b.manualInventoryBusy||
       b.pilotApply||b.pendingStackRequest||this.pistonExclusive||this.crystals.piston||this.crystals.boost||
       this.consumeTask||this.worker.running||!this.config.crystalaura||this.config.crystalSwap!=='Switch')return;
    if(Date.now()-(this.handSyncAt||0)<100)return;
    this.handSyncAt=Date.now();
    require('../../model/combat/crystalaura/mainhand').restoreSword(this,enemy);
  }
  async combat(enemy, signal) {
    const b = this.bot,
      point = enemy.position.offset(0, 1, 0),
      manualFollow = this.followingOwnsMovement()||!!this.holePosition?.plan||!!b.settling&&!!b._physicsInterval;
    if (!manualFollow && !this.tactics?.active && !this.crystals.boost && this.config.anticrystal && !b.handUse && !this.travel.embed && !this.travel.flight?.jetpack && !this.travel.floorEscape && Date.now() > (this.burrowBlockedUntil || 0)) this.travel.bury(this.config.burrowDepth);
    const effect = b.effects.get(5);
    const potion = equipment.strengthPotion(b);
    const crystalPending=this.crystals.obs.noticeActive()||this.crystals.pipeline.pending||
      this.crystals.pendingBreak||this.crystals.pendingCrystal;
    if(this.tactics){
      if(crystalPending)this.tactics.report.potion='crystal_pending';
      else this.tactics.potion();
    }
    const mode=this.combatMode||'normal';
    const goal=this.tactics?.goal||enemy.position;
    const launchWanted=!manualFollow&&this.config.jetpack&&!b.settling&&!this.travel.passage&&!this.travel.flight&&
      !this.tactics?.fortify&&!this.crystals.piston&&!this.selfDefense.task&&!this.travel.defenseLocked?.()&&
      !this.tactics?.report.hold&&b.entity.position.distanceTo(goal)>(this.tactics?.trip?.stop??Math.min(3.6,this.config.range*.75))+1&&
      !this.holdCombatHole(enemy);
    if (mode==='normal' && potion && !this.crystals.boost && !(launchWanted&&b.find('end_crystal')&&b.name(b.offhand?.[0]).includes('totem')&&Date.now()>=(this.crystals.boostRetryAt||0)) && !crystalPending && (!effect || effect.expires <= Date.now()) && Date.now() - this.lastStrength > 10000) this.startUse('力のポーション', potion);
    if (signal?.aborted || !b.actors.has(String(enemy.id)) || !require('../../model/combat/targeting/tactics').eligible(this, enemy)) return;
    if (mode!=='normal') return this.restrictedCombat(enemy, mode, signal);
    if (this.consumeTask || b.handUse) {
      this.combatWaiting = '飲食しながら追尾中';
      return;
    }
    if(launchWanted&&!this.crystals.boost&&Date.now()>=(this.travel.blockFlightUntil||0)){
      await this.maintenance('Jetpack',()=>this.crystals.jetpackTick({position:goal,player:true,reserveHP:mode==='retreat'?8:4},signal),signal);
      if(this.crystals.boost||this.travel.flight?.jetpack)return;
    }
    if (!this.crystals.boost && blockTactics.enabled(this,'AutoFill') && this.fillHole?.walls.some(q => require('../shared/util').air(b.blockAt(q)))) {
      let filled=false;
      await this.maintenance('AutoFill',async()=>{filled=await blockTactics.fill(this,null,signal);},signal);
      if(filled)return;
    }
    if (!manualFollow && !b.settling && Date.now()>=(this.travel.blockFlightUntil||0) && this.config.jetpack && this.crystals.boost) {
      await this.maintenance('Jetpack', () => this.crystals.jetpackTick(this.tactics?.active&&this.tactics.goal?{position:this.tactics.goal,player:true}:enemy, signal), signal);
      if (this.travel.flight?.jetpack||this.crystals.boost) return;
    }
    if (!manualFollow && this.selfDefense.required && !this.crystals.piston) this.selfDefense.motion(enemy);
    if (!manualFollow && (!this.selfDefense.required || require('../../model/combat/defense/self-defense').protectedHole(b, this.selfDefense.pose().floored(), {anvil:true})) && this.crystals.pistonReady() && (this.crystals.piston || this.crystals.canPiston(enemy))) {
      this.pistonExclusive = true;
      this.crystals.trapAbort?.abort();
      this.travel.stopFollowing();
      this.combatWaiting = 'PAを専用実行中・KAとCAを待機';
      try {
        if (this.meleeTask) await this.meleeTask;
        if (!signal?.aborted) await this.maintenance('Crystal/PA', () => this.crystals.tick(enemy, signal), signal);
      } finally {
        this.pistonExclusive = false;
      }
      return;
    }
    this.syncCombatHand(enemy);
    const doCrystals = async () => {
      if (this.config.crystalaura || this.config.pistoncrystal || this.crystals.piston) await this.maintenance('Crystal/PA', () => this.crystals.tick(enemy, signal, {
        allowPiston: !manualFollow
      }), signal);
    };
    const plan = (this.config.chain || this.config.crystalPipeline>1) && this.config.crystalaura && !this.crystals.boost ?
      this.crystals.preparePlan(enemy) : null;
    const chainReady = plan?.kind==='chain' && !plan.missing;
    const distance = b.entity.position.distanceTo(enemy.position);
    const sword=this.config.killaura&&this.meleeDistance(enemy)<=this.config.range&&this.canSeeEnemy(enemy)?this.combatSword():null;
    const inReach=!!sword;
    const pendingNotice=this.crystals.obs.noticeActive();
    const fastCA=!!(pendingNotice&&this.config.crystalaura&&!this.crystals.piston&&!this.crystals.boost);
    const caFirst=fastCA&&(this.postPlaceMode()||!inReach||sword?.slot>=9||this.config.rotateDelayKA>0)&&(!chainReady||this.config.chainKAFirst===false||
      sword?.slot>=9||this.config.rotateDelayKA>0);
    const post=this.postMelee;
    if(!this.postPlaceMode() || !inReach || post?.target!==String(enemy.id) ||
        post?.dimension!==b.dimensionId) this.postMelee=null;
    const waiting=this.postMelee && Date.now()<this.postMelee.due;
    if(waiting)this.expediteCombat(this.postMelee.due);
    const afterPlacement=this.postPlaceMode() && !this.postMelee && inReach && !chainReady &&
      (plan ? plan.missing>0 : !this.config.chain && !this.crystals.pendingCrystal) &&
      Date.now()-this.crystals.lastPlace>=this.config.crystalPlaceDelay &&
      !!b.find('end_crystal');
    let meleeAttempted=false;
    const melee=async()=>{
      if(meleeAttempted||waiting||!inReach||signal?.aborted)return;
      meleeAttempted=true;
      this.postMelee=null;
      if(this.meleeTask)await this.meleeTask;
      else await this.performMelee(enemy,signal);
    };
    const syncedCrystals=async()=>{
      const stamp=this.crystals.placementSerial||0;
      await doCrystals();
      if(!afterPlacement || signal?.aborted)return;
      if((this.crystals.placementSerial||0)!==stamp && this.deferMelee(enemy))return;
      await melee();
    };
    if(caFirst&&!this.selfDefense.required&&!this.meleeTask){
      await syncedCrystals();
      if(!afterPlacement)await melee();
      return;
    }
    if (inReach) {
      if(this.meleeTask){await this.meleeTask;meleeAttempted=true;}
      if(chainReady && this.config.chainKAFirst!==false && waiting)return;
      if (!afterPlacement && (!chainReady || this.config.chainKAFirst!==false)) await melee();
      if (chainReady && !signal?.aborted) {
        await doCrystals();
        if (this.config.chainKAFirst===false) await melee();
        return;
      }
    } else if (!manualFollow && (this.config.killaura || this.config.crystalaura || this.config.pistoncrystal)) {
      this.updateCombatChase(enemy);
      if (distance <= this.config.range && !this.canSeeEnemy(enemy)) this.combatWaiting = '壁を避けて敵に接近中';
    }
    if (signal?.aborted || this.consumeTask || b.handUse) return;
    if((fastCA||plan?.kind==='chain') && !this.selfDefense.required) {
      await syncedCrystals();
      return;
    }
    if (blockTactics.modules.some(name => blockTactics.enabled(this, name))) {
      let used = false;
      await this.maintenance('Block tactics', async () => {
        used = await blockTactics.tick(this, enemy, signal);
      }, signal);
      if (used) {if(afterPlacement)await melee();return;}
    }
    await syncedCrystals();
    if (!manualFollow && (this.config.feettrap || this.selfDefense.required) && !b.handUse && !this.consumeTask) this.selfDefense.motion(enemy);

  }
  // v0.3.43: combat while Battle is in escape/recover. Melee only in reach
  // (no chase), FeetTrap/SelfAnvil for the hole, CA only in a hard hole with
  // the defensive self-damage cap (safety.temporaryCap).
  async restrictedCombat(enemy, mode, signal) {
    const b=this.bot;
    this.combatWaiting='防御モード: '+mode;
    if (this.consumeTask || b.handUse) return;
    const sword=this.config.killaura&&this.meleeDistance(enemy)<=this.config.range&&this.canSeeEnemy(enemy)?this.combatSword():null;
    if (sword) { if(this.meleeTask)await this.meleeTask;else await this.performMelee(enemy,signal); }
    if (signal?.aborted || this.consumeTask || b.handUse) return;
    const goal=this.tactics?.goal;
    if (mode==='retreat' && this.config.jetpack && goal && ['HoleSnap','TargetTP'].includes(this.tactics.owner) && (this.crystals.boost||b.entity.position.distanceTo(goal)>(this.tactics.owner==='TargetTP'?3.5:6)) &&
        !b.settling && Date.now()>=(this.travel.blockFlightUntil||0)) {
      await this.maintenance('Jetpack', () => this.crystals.jetpackTick({position:goal,player:true,reserveHP:mode==='retreat'?8:4}, signal), signal);
      return;
    }
    if (mode==='defensive') {
      if (blockTactics.modules.some(name => blockTactics.enabled(this, name))) {
        let used=false;
        await this.maintenance('Block tactics', async () => { used = await blockTactics.tick(this, enemy, signal); }, signal);
        if (used) return;
      }
      if (this.config.crystalaura && !this.crystals.piston) await this.maintenance('Crystal/PA', () => this.crystals.tick(enemy, signal, {allowPiston:false}), signal);
      if ((this.config.feettrap || this.selfDefense.required) && !b.handUse && !this.consumeTask) this.selfDefense.motion(enemy);
    }
  }
  async receiveBox(signal) {
    const b = this.bot,
      w = this.worker;
    let state = w.state.autoBox;
    if (!state) {
      let position = null,
        name = null;
      const p = b.entity.position;
      for (let x = Math.floor(p.x) - 10; x <= Math.floor(p.x) + 10; x++)
        for (let z = Math.floor(p.z) - 10; z <= Math.floor(p.z) + 10; z++)
          for (let y = Math.floor(p.y) - 3; y <= Math.floor(p.y) + 3; y++) {
            const q = new Vec3(x, y, z),
              block = b.blockAt(q);
            if (block && /shulker_box$/.test(block.name) && p.distanceTo(q) <= 10 && Date.now() - (this.boxVisited?.get(key(q)) || 0) > 10000 && (!position || p.distanceTo(q) < p.distanceTo(position))) {
              position = q;
              name = block.name;
            }
          }
      const external = !!position;
      if (!position) {
        const box = b.list().find(i => /shulker_box$/.test(i.name) && !this.processedBoxes.has(i.name + ':' + i.raw.stack_id));
        if (!box) return false;
        position = w.supplySpot();
        name = box.name;
        await b.openInventory(signal);
        if (box.slot !== 8) await b.swap(box.slot, 8);
        b.closeContainer();
        state = w.state.autoBox = {
          name,
          position: {
            x: position.x,
            y: position.y,
            z: position.z
          },
          phase: 'placing'
        };
        this.manager.store.save();
        await w.placeOwned(position, b.find(name), 'shulker', signal);
      }
      state = w.state.autoBox = {
        name,
        position: {
          x: position.x,
          y: position.y,
          z: position.z
        },
        phase: 'placed',
        external
      };
      this.manager.store.save();
    }
    const pos = new Vec3(state.position.x, state.position.y, state.position.z);
    if (state.phase === 'placing') {
      const block = b.blockAt(pos);
      if (!block || block.name !== state.name) throw Error('補給シュルカーの設置を確認できません。手動確認してください');
      state.phase = 'placed';
    }
    if (state.phase === 'placed') {
      if (!b.reach({
          position: pos
        })) {
        this.travel.unbury();
        const p = b.entity.position,
          approach = pos.offset(Math.sign(p.x - pos.x) * 2, 0, Math.sign(p.z - pos.z) * 2);
        await this.travel.walk(approach, 'walk', signal);
        this.receivedAt = Date.now();
        return false;
      }
      const box = await b.openContainer(pos, signal);
      if (box.items.length !== 27) throw Error('シュルカーの27枠を確認できません');
      await require('../../model/inventory/supply/supply-needs').takeNeeded(b, box, this.config, signal, 1);
      if (state.external) {
        b.closeContainer();
        this.boxVisited ??= new Map();
        this.boxVisited.set(key(pos), Date.now());
        w.state.autoBox = null;
        this.manager.store.save();
        this.dirty = true;
        this.receivedAt = Date.now();
        return true;
      }
      state.empty = box.items.every(i => !i || !i.network_id);
      b.closeContainer();
      this.manager.store.save();
      if (!b.items.some(i => !i)) throw Error('シュルカーの回収用にインベントリを1枠空けてください');
      const item = await w.collectPlaced(pos, state.name, signal);
      state.phase = 'carried';
      state.stackId = item.raw.stack_id;
      this.manager.store.save();
    }
    if (state.phase === 'stored') {
      await w.recoverChest(new Vec3(state.chest.x, state.chest.y, state.chest.z), signal);
      w.state.autoBox = null;
      this.manager.store.save();
      return true;
    }
    const item = b.list().find(i => i.name === state.name && i.raw.stack_id === state.stackId);
    if (!item) throw Error('回収した補給シュルカーの識別ができません。手動確認してください');
    if (state.empty) await b.drop(item.slot, 1);
    else if (b.find('ender_chest') && b.tool(true) || state.chest) {
      let chestPos;
      if (state.chest) chestPos = new Vec3(state.chest.x, state.chest.y, state.chest.z);
      else {
        chestPos = w.supplySpot();
        state.chest = {
          x: chestPos.x,
          y: chestPos.y,
          z: chestPos.z
        };
        this.manager.store.save();
        await w.placeOwned(chestPos, b.find('ender_chest'), 'ender_chest', signal);
      }
      const chest = await b.openContainer(chestPos, signal),
        free = chest.items.findIndex(i => !i);
      if (free < 0) throw Error('エンダーチェストが満杯です。シュルカーを保持します');
      await b.transfer(false, item.slot, true, free, 1);
      b.closeContainer();
      state.phase = 'stored';
      this.manager.store.save();
      await w.recoverChest(chestPos, signal);
    } else this.notice('中身入りシュルカーを保持しました。エンダーチェストとシルクタッチがあれば収納できます');
    this.processedBoxes.add(item.name + ':' + item.raw.stack_id);
    w.state.autoBox = null;
    this.manager.store.save();
    this.dirty = true;
    this.receivedAt = Date.now();
    this.notice('シュルカーから装備を取り出しました');
    return true;
  }
  listen(event,handler){
    this.bot.on(event,handler);
    this.botListeners.push([event,handler]);
  }
  destroy() {
    this.worker.kitJob?.stop('Disconnected');if(this.bowAbort){this.bowStopReason='disconnected';this.bowAbort.abort();}this.bowDetach?.();
    if (this.destroyed) return;
    this.destroyed = true;
    this.postMelee=null;
    for(const [event,handler] of this.botListeners)this.bot.removeListener(event,handler);
    this.botListeners.length=0;
    this.urgentTotem?.destroy();
    this.shieldSwap?.destroy();
    this.autoLog.destroy();
    this.ignActions.destroy();
    this.follower.destroy();
    this.selfDefense.destroy();
    clearTimeout(this.combatWakeTimer);
    clearTimeout(this.equipmentWake);
    this.combatAbort?.abort();
    clearInterval(this.combatTimer);
    this.consumeAbort?.abort();
    clearInterval(this.motionTimer);
    this.travel.stopFollowing();
    this.travel.destroy();
    this.debug.destroy();
    this.crystals.destroy();
    this.safety.cancel();
    clearInterval(this.timer);
    this.abort?.abort();
    this.travel.route = null;
    this.travel.flight = null;
    this.travel.embed = null;
  }
}
Object.assign(Runtime.prototype, require('../../model/combat/killaura/killaura'));
module.exports = {
  Runtime,
  defaults
};
