/**
 * Physics Tick Engine for bedrockflayer.
 *
 * Runs at 20 TPS (50ms per tick). Each tick:
 * 1. Read control state (forward/back/left/right/jump/sprint/sneak)
 * 2. Apply acceleration from controls
 * 3. Apply gravity
 * 4. Resolve collisions with the world
 * 5. Apply drag/friction
 * 6. Send PlayerAuthInput packet to the server
 * 7. Emit 'physicsTick' and 'move'
 */

const { Vec3 } = require('../utils/vec3')
const { moveEntity, isInWater, isInLava, isOnClimbable } = require('./collision')
const C = require('./constants')
const { markPhysics } = require('../../../../src/diagnostics/debug')

function physicsPlugin(bot) {
    // ---- Control state ----
    bot.controlState = {
        forward: false,
        back: false,
        left: false,
        right: false,
        jump: false,
        sprint: false,
        sneak: false
    }

    bot._jumpCooldown = 0
    bot._physicsInterval = null
    bot._lastSentPos = null

    // ---- Start the tick loop on spawn ----
    bot.on('spawn', () => {
        if (bot.physicsEnabled && !bot._physicsInterval) {
            bot._lastSentPos = bot.entity ? bot.entity.position.clone() : null
            _startPhysicsLoop(bot)
        }
    })

    // ---- Stop on disconnect ----
    bot.on('end', () => {
        _stopPhysicsLoop(bot)
    })

    const {grounding,transition}=require('../../../../src/bedrock/positions')
    // Respect authoritative knockback and currents for our own actor.
    bot.client.on('set_entity_motion', packet => {
        if (bot._runtimeEntityId != null && String(packet.runtime_entity_id) === String(bot._runtimeEntityId) && packet.velocity && bot.entity && !bot.dead && ['x','y','z'].every(k => Number.isFinite(packet.velocity[k]))) {
            const config=bot.motion?.runtime?.config||{}
            const horizontal=config.velocity?Math.max(0,Math.min(100,config.velocityHorizontal??0))/100:1
            // Keep the actual lift of a requested Jetpack launch. Regular
            // hits retain the saved Velocity settings.
            const boost=bot.motion?.runtime?.crystals?.boost
            const launching=boost?.approvedWithTotem&&boost.attackedAt&&!boost.noted&&Date.now()-boost.attackedAt<1000
            const vertical=launching?1:config.velocity?Math.max(0,Math.min(100,config.velocityVertical??0))/100:1
            const oldY=bot.entity.velocity.y
            const vy=vertical===0 && oldY<0 && !bot.entity.onGround ? oldY : packet.velocity.y*vertical
            bot.entity.velocity = new Vec3(packet.velocity.x*horizontal, vy, packet.velocity.z*horizontal)
            bot.lastServerMotion = { at: Date.now(), received: { ...packet.velocity }, applied: { ...bot.entity.velocity }, count: (bot.lastServerMotion?.count || 0) + 1 }
        }
    })

    // ---- Handle server position corrections ----
    bot.client.on('correct_player_move_prediction', (packet) => {
        if (packet.prediction_type === 'vehicle' || packet.prediction_type === 1) return
        if (packet.position && packet.position.x !== undefined && bot.entity) {
            if (packet.tick && bot.lastCorrectionTick && BigInt(packet.tick) < bot.lastCorrectionTick) return
            if (packet.tick) bot.lastCorrectionTick = BigInt(packet.tick)
            bot.serverPosition = { ...packet.position }
            const pos = require('../../../../src/bedrock/positions').serverPosition(bot, packet.position, 'correct_player_move_prediction')
            // v0.3.36: how far and from where the server moved us (Debug).
            { const q = bot.entity.position; bot.lastCorrection = { at: Date.now(), kind: 'prediction', distance: Math.hypot(pos.x - q.x, pos.y - q.y, pos.z - q.z), from: { x: q.x, y: q.y, z: q.z }, to: { x: pos.x, y: pos.y, z: pos.z }, onGround: packet.on_ground } }
            bot.entity.position.x = pos.x
            bot.entity.position.y = pos.y
            bot.entity.position.z = pos.z
            bot.position = bot.entity.position.clone()
            bot._lastSentPos = bot.entity.position.clone()
            if (packet.on_ground !== undefined) {
                bot.entity.onGround = packet.on_ground
            }
            const delta = packet.delta
            bot.entity.velocity = delta && ['x','y','z'].every(k => Number.isFinite(delta[k])) ? new Vec3(delta.x,delta.y,delta.z) : new Vec3(0,0,0)
            transition(bot,'prediction',packet.on_ground)
            bot.positionCorrections = (bot.positionCorrections || 0) + 1
            bot.emit('forcedMove')
        }
    })

    // ---- Handle teleport (move_player from server) ----
    bot.client.on('move_player', (packet) => {
        const runtimeId = typeof packet.runtime_id === 'bigint'
            ? packet.runtime_id.toString()
            : String(packet.runtime_id)
        const mode = typeof packet.mode === 'number' ? ['normal', 'reset', 'teleport', 'rotation'][packet.mode] : packet.mode
        if (runtimeId === String(bot._runtimeEntityId)) {
            // Only reset/teleport count as corrections; normal own movement still synchronizes.
            if (mode !== 'rotation' && packet.position && packet.position.x !== undefined && bot.entity) {
                bot.serverPosition = { ...packet.position }
                const pos = require('../../../../src/bedrock/positions').serverPosition(bot, packet.position, 'move_player')
                // v0.3.37: a reset to where we already are (field Debug 11:49:
                // bursts of 7 resets 50 ms apart, distance 0) moved nothing.
                // It is still applied and counted here; the runtime/travel
                // handlers see kind 'reset-echo' and skip the rollback
                // reaction (stop chase, abort combat, slowdown).
                const q0 = bot.entity.position, echo = mode === 'reset' && Math.hypot(pos.x - q0.x, pos.z - q0.z) < 0.05 && Math.abs(pos.y - q0.y) < 0.1
                if (mode === 'reset' || mode === 'teleport') { const q = bot.entity.position; bot.lastCorrection = { at: Date.now(), kind: echo ? 'reset-echo' : mode, distance: Math.hypot(pos.x - q.x, pos.y - q.y, pos.z - q.z), from: { x: q.x, y: q.y, z: q.z }, to: { x: pos.x, y: pos.y, z: pos.z } } }
                if (echo) bot.positionEchoes = (bot.positionEchoes || 0) + 1
                bot.entity.position.x = pos.x
                bot.entity.position.y = pos.y
                bot.entity.position.z = pos.z
                bot.position = bot.entity.position.clone()
                if (packet.on_ground !== undefined) bot.entity.onGround = !!packet.on_ground
                // A normal position echo is not a teleport. Resetting velocity
                // on every echo cancels gravity, walking and server knockback.
                if (mode === 'reset' || mode === 'teleport') {
                    bot.entity.velocity.x = 0
                    bot.entity.velocity.y = 0
                    bot.entity.velocity.z = 0
                }
                if(mode==='reset'||mode==='teleport')transition(bot,mode,packet.on_ground)
                else grounding(bot,'echo',packet.on_ground)
                bot.lastOwnMove = { at: Date.now(), mode, onGround: bot.entity.onGround, position: { ...pos } }
                if (packet.pitch !== undefined) bot.entity.pitch = packet.pitch * Math.PI / 180
                if (Number.isFinite(packet.yaw)) bot.entity.headYaw=bot.entity.yaw = packet.yaw * Math.PI / 180
                bot._lastSentPos = bot.entity.position.clone()
                if (mode === 'teleport') bot.pendingTeleport = true
                if (mode === 'reset' || mode === 'teleport') {
                    bot.positionCorrections = (bot.positionCorrections || 0) + 1
                    bot.emit('forcedMove')
                }
            }
        }
    })
}

// ---- Core tick function ----

function _simulateTick(bot) {
    if (!bot.entity || bot.connected === false || bot.dead || bot.ended) return
    const ground=require('../../../../src/bedrock/positions').grounding(bot,'tick')
    if(bot.checkLanding&&ground.known){
        bot.checkLanding=false
        bot.settling=!ground.support&&!require('../../../../src/bedrock/positions').inspect(bot,bot.entity.position).overlaps.length
    }
    if(ground.support||bot.motion?.embed)bot.settling=false
    if(bot.settling&&bot.motion?.flight?.combat){
        bot.motion.flight=null
        bot.motion.waiting='落下中・着地後に移動先を再確認'
        bot.controlState.forward=false
        if(bot.gliding)bot.motion.glide(false)
    }
    const manual = bot.pilotApply;
    if (manual) manual();
    const escapingWater = !manual && bot.safety?.update();
    if (!manual && !escapingWater && !(bot.settling && (!bot.motion?.flight||bot.motion.flight.combat) && !bot.motion?.floorEscape && !bot.motion?.elytra) && bot.motion?.step()) {
        markPhysics(bot, 'motion_override', bot.motion.embed ? 'AntiCrystalの位置制御' : bot.motion.floorEscape || bot.collisionState?.jumpedFromFloor ? '受信済みの床の重なりからジャンプ復帰' : '飛行・着地の位置制御')
        bot.position = bot.entity.position.clone()
        _sendPositionPacket(bot, 0, (bot.motion?.following || bot.motion?.flight || bot.motion?.passage) && bot.controlState.forward ? -1 : 0); bot.tick++; bot.emit('physicsTick'); return
    }
    if (require('../../../../src/bedrock/positions').guardPenetration(bot)) {
        markPhysics(bot, 'collision_hold', '体とブロックの重なり・位置補正待ち')
        _sendPositionPacket(bot, 0, 0); bot.tick++; bot.emit('physicsTick'); return
    }
    // Stopping controls does not freeze gravity. Apply normal collision and
    // falling physics in received terrain, including while waiting to join.
    // During idle loading, missing terrain must not act as a mid-air brake.
    // Active navigation still waits for terrain before entering unknown space.
    const floor = bot.blockAt?.(bot.entity.position.offset(0, -0.1, 0))
    if (floor?.solid && floor.name !== 'unknown' && bot.entity.onGround) bot.terrainEstablished = true
    if ((!bot.naturalIdleFall || bot.terrainEstablished || bot.terrainDecodeFailed) && !ground.support && (!floor || floor.name === 'unknown')) {
        markPhysics(bot, 'terrain_wait', bot.terrainDecodeFailed ? '地形デコード失敗・再受信待ち' : '足元の地形が未受信・判別不能')
        // Hold the pose until the floor is known; retain a fresh server impulse
        // briefly so a chunk boundary does not discard knockback before decoding.
        if (!bot.lastServerMotion || Date.now() - bot.lastServerMotion.at > 250) bot.entity.velocity = new Vec3(0, 0, 0)
        _sendPositionPacket(bot, 0, 0); bot.tick++; bot.emit('physicsTick'); return
    }

    const entity = bot.entity
    const look=bot.combatLook
    if(look&&look.epoch===bot.positionEpoch&&look.owner===bot.actionHandBusy&&!manual){
        entity.headYaw=entity.yaw=look.yaw
        entity.pitch=look.pitch
    }
    markPhysics(bot, 'normal', escapingWater ? '水中避難・通常物理' : '通常の重力・衝突処理')
    const cs = bot.controlState

    // --- Determine environment ---
    const inWater = bot.blockAt ? isInWater(bot, entity) : false
    const inLava = bot.blockAt ? isInLava(bot, entity) : false
    const onClimbable = bot.blockAt ? isOnClimbable(bot, entity) : false
    bot.liquidState = inWater ? 'water' : inLava ? 'lava' : 'dry'

    if(inWater||inLava||onClimbable)bot.settling=false
    // --- Calculate horizontal input vector ---
    let inputX = 0
    let inputZ = 0

    if (cs.forward) inputZ -= 1
    if (cs.back) inputZ += 1
    if (cs.left) inputX -= 1
    if (cs.right) inputX += 1

    // Normalize diagonal movement
    let inputLen = Math.sqrt(inputX * inputX + inputZ * inputZ)
    if (inputLen > 0) {
        inputX /= inputLen
        inputZ /= inputLen
    }

    // Combat may turn the camera toward a crystal while navigation continues.
    // Recompute local input so the world-space route is preserved across turns.
    if (bot.desiredMoveWorld && inputLen > 0) {
        const d = bot.desiredMoveWorld, yaw = entity.yaw
        inputX = -d.x * Math.cos(yaw) - d.z * Math.sin(yaw)
        inputZ = d.x * Math.sin(yaw) - d.z * Math.cos(yaw)
        inputLen = Math.hypot(inputX, inputZ)
    }
    // Rotate input by yaw
    const yaw = entity.yaw
    const sinYaw = Math.sin(yaw)
    const cosYaw = Math.cos(yaw)
    const moveX = -inputX * cosYaw + inputZ * sinYaw
    const moveZ = -inputX * sinYaw - inputZ * cosYaw

    // --- Determine speed multiplier ---
    let speed = C.PLAYER_SPEED
    if (entity.movementSpeed !== undefined && entity.movementSpeed !== null) {
        speed = entity.movementSpeed
    }
    if (cs.sprint && inputZ < 0) {
        speed *= C.SPRINT_MULTIPLIER
    }
    if (cs.sneak) {
        speed *= C.SNEAK_MULTIPLIER
    }

    // Water/lava reduces speed
    if (inWater) speed = C.WATER_SPEED
    if (inLava) speed = C.LAVA_SPEED

    // --- Apply horizontal acceleration ---
    const eatingSpeed = bot.handUse && bot.motion?.runtime?.config?.noSlow !== false ? (bot.motion?.runtime?.config?.eatSpeed ?? .12) : 0
    const respondingToImpulse = bot.lastServerMotion && Date.now() - bot.lastServerMotion.at < 250 &&
        Math.hypot(bot.lastServerMotion.applied.x, bot.lastServerMotion.applied.z) > .001
    if (!respondingToImpulse && (bot.desiredMoveSpeed > 0 || eatingSpeed > 0) && inputLen > 0) {
        const length = Math.hypot(moveX, moveZ) || 1
        const desired = eatingSpeed || bot.desiredMoveSpeed
        const requested = Math.min(desired, inWater ? .15 : desired)
        entity.velocity.x = moveX / length * requested
        entity.velocity.z = moveZ / length * requested
    } else {
        entity.velocity.x += moveX * speed
        entity.velocity.z += moveZ * speed
    }

    // --- Jumping ---
    if (cs.jump) {
        if (entity.onGround && bot._jumpCooldown <= 0) {
            entity.velocity.y = C.JUMP_VELOCITY

            // Sprint-jump boost - apply in movement direction
            if (cs.sprint && inputZ < 0) {
                const moveLen = Math.sqrt(moveX * moveX + moveZ * moveZ)
                if (moveLen > 0) {
                    entity.velocity.x += (moveX / moveLen) * C.SPRINT_JUMP_BOOST
                    entity.velocity.z += (moveZ / moveLen) * C.SPRINT_JUMP_BOOST
                }
            }

            bot._jumpCooldown = C.JUMP_COOLDOWN_TICKS
        } else if (inWater || inLava) {
            entity.velocity.y = Math.min(.16, entity.velocity.y + 0.04)
        } else if (onClimbable) {
            entity.velocity.y = C.LADDER_CLIMB_SPEED
        }
    }

    if (bot._jumpCooldown > 0) bot._jumpCooldown--

    // --- Sneaking on ladder: limit fall speed ---
    if (onClimbable && cs.sneak) {
        entity.velocity.y = Math.max(entity.velocity.y, -C.LADDER_MAX_SPEED)
    } else if (onClimbable && entity.velocity.y < -C.LADDER_MAX_SPEED) {
        entity.velocity.y = -C.LADDER_MAX_SPEED
    }

    // --- Apply gravity ---
    if (!onClimbable) {
        const gravity = inWater || inLava ? C.WATER_GRAVITY : C.GRAVITY
        if (!entity.onGround) entity.velocity.y -= gravity
        else if (entity.velocity.y <= 0) entity.velocity.y = -gravity
    }

    // Clamp terminal velocity
    if (entity.velocity.y < C.TERMINAL_VELOCITY) {
        entity.velocity.y = C.TERMINAL_VELOCITY
    }

    if (bot.motion?.runtime?.worker?.state?.desktopSettings?.NoWeb?.enabled || bot.webMovement?.inside)
        require('../../../../model/movement/navigation/no-web').applyWeb(bot,moveX,moveZ,respondingToImpulse,inWater||inLava)
    // --- Resolve collisions ---
    if (bot.blockAt) {
        const width = entity.width || C.PLAYER_WIDTH
        const height = cs.sneak ? C.SNEAK_HEIGHT : (entity.height || C.PLAYER_HEIGHT)
        const requested = { ...entity.velocity }
        const result = moveEntity(bot, entity, entity.velocity, width, height)
        const head = bot.blockAt(entity.position.offset(0, 1.62, 0))
        if (inWater && cs.jump && head && !head.solid && !head.isLiquid &&
            ((Math.abs(requested.x) > .01 && result.velocity.x === 0) || (Math.abs(requested.z) > .01 && result.velocity.z === 0))) {
            // Vanilla-style water exit impulse; normal collision still checks the ledge.
            result.velocity.y = Math.max(result.velocity.y, .3)
        }
        entity.position.x = result.position.x
        entity.position.y = result.position.y
        entity.position.z = result.position.z
        entity.velocity.x = result.velocity.x
        entity.velocity.y = result.velocity.y
        entity.velocity.z = result.velocity.z
        entity.onGround = result.onGround
        if(result.onGround)bot.settling=false
    } else {
        // No world loaded — just apply velocity directly
        entity.position.x += entity.velocity.x
        entity.position.y += entity.velocity.y
        entity.position.z += entity.velocity.z
        if (entity.position.y < -64) {
            entity.position.y = -64
            entity.velocity.y = 0
            entity.onGround = true
        }
    }

    // --- Apply drag/friction ---
    if (inWater) {
        entity.velocity.x *= C.WATER_DRAG
        entity.velocity.y *= C.WATER_DRAG
        entity.velocity.z *= C.WATER_DRAG
    } else if (inLava) {
        entity.velocity.x *= C.LAVA_DRAG
        entity.velocity.y *= C.LAVA_DRAG
        entity.velocity.z *= C.LAVA_DRAG
    } else {
        const friction = entity.onGround ? C.GROUND_FRICTION : C.AIR_FRICTION
        entity.velocity.x *= friction
        entity.velocity.y *= C.DRAG
        entity.velocity.z *= friction
    }

    // --- Clamp small velocities to zero ---
    if (Math.abs(entity.velocity.x) < 0.003) entity.velocity.x = 0
    if (Math.abs(entity.velocity.z) < 0.003) entity.velocity.z = 0

    // --- Update bot position ---
    bot.position = entity.position.clone()

    // --- Send PlayerAuthInput to server ---
    _sendPositionPacket(bot, inputX, inputZ)

    // --- Increment tick counter ---
    bot.tick++

    // --- Emit events ---
    bot.emit('physicsTick')
    bot.emit('move')
}

function _buildInputData(cs) {
    let flags = 0n

    // Bit positions from official minecraft-data InputFlag definition (bedrock_1.21.0)
    if (cs.jump) flags |= 1n << 6n   // jumping (bit 6)
    if (cs.sneak) flags |= 1n << 8n  // sneaking (bit 8)
    if (cs.sneak && cs.back) flags |= 1n << 9n // sneak_down (bit 9)
    if (cs.sprint) flags |= 1n << 20n // sprinting (bit 20)

    if (cs.forward) flags |= 1n << 10n // up (forward movement)
    if (cs.back) flags |= 1n << 11n   // down (backward movement)
    if (cs.left) flags |= 1n << 12n   // left
    if (cs.right) flags |= 1n << 13n  // right

    const moving = (cs.forward || cs.back || cs.left || cs.right) && !(cs.forward && cs.back && cs.left && cs.right)
    if (moving && cs.forward && cs.left) flags |= 1n << 14n  // up_left
    if (moving && cs.forward && cs.right) flags |= 1n << 15n // up_right

    return flags
}

function _getPacketOptions(bot) {
    const startGameData = bot.client?.startGameData
    if (!startGameData) {
        return { input_mode: 0, play_mode: 0, interaction_model: 0 }
    }

    const engineVersion = startGameData.engine || ''
    const versionParts = engineVersion.split('.')
    const major = parseInt(versionParts[0] || '0', 10)
    const minor = parseInt(versionParts[1] || '0', 10)

    const interaction_model = (major > 1 || (major === 1 && minor >= 19)) ? 1 : 0

    return {
        input_mode: 0,
        play_mode: 0,
        interaction_model
    }
}

function _sendPositionPacket(bot, inputX, inputZ) {
    if (bot.shieldSneaking) bot.controlState.sneak = true
    if (!bot.entity || !bot.client) return

    if ((bot.shieldSneaking || bot._lastShieldSneak) && require('../../../../src/bedrock/movement-wire').mode(bot) === 'legacy') {
        const desired = !!bot.controlState.sneak
        if (desired !== !!bot._lastShieldSneak) {
            const position = { x: 0, y: 0, z: 0 }
            bot.client.queue('player_action', {
                runtime_entity_id: BigInt(bot._runtimeEntityId),
                action: desired ? 'start_sneak' : 'stop_sneak',
                position, result_position: position, face: 0
            })
            bot._lastShieldSneak = desired
        }
    }

    const entity = bot.entity
    const cs = bot.controlState
    const look=bot.combatLook
    if(look&&look.epoch===bot.positionEpoch&&look.owner===bot.actionHandBusy&&!bot.pilotApply){
        bot.lookAt(look.point,false)
        look.yaw=entity.yaw
        look.pitch=entity.pitch
    }

    // Anti uses a collision-checked logical pose but still needs the same
    // camera-relative input as ordinary walking. Sending "forward" while the
    // camera faces a crystal made the server reject sideways chase/retreat.
    if (bot.desiredMoveWorld && Math.hypot(inputX, inputZ) > 0) {
        const d = bot.desiredMoveWorld, yaw = entity.yaw || 0
        inputX = -d.x * Math.cos(yaw) - d.z * Math.sin(yaw)
        inputZ = d.x * Math.sin(yaw) - d.z * Math.cos(yaw)
    }

    const dx = entity.position.x - (bot._lastSentPos ? bot._lastSentPos.x : entity.position.x)
    const dy = entity.position.y - (bot._lastSentPos ? bot._lastSentPos.y : entity.position.y)
    const dz = entity.position.z - (bot._lastSentPos ? bot._lastSentPos.z : entity.position.z)

    const packetOpts = _getPacketOptions(bot)

    try {
        bot.client.queue('player_auth_input', {
            pitch: entity.pitch || 0,
            yaw: entity.yaw || 0,
            position: {
                x: entity.position.x,
                y: entity.position.y + C.PLAYER_EYE_HEIGHT,
                z: entity.position.z
            },
            move_vector: {
                x: inputX || 0,
                y: inputZ || 0
            },
            analogue_move_vector: {
                x: inputX || 0,
                y: inputZ || 0
            },
            head_yaw: entity.headYaw !== undefined ? entity.headYaw : (entity.yaw || 0),
            input_data: _buildInputData({ ...cs, forward: inputZ < -.05, back: inputZ > .05, left: inputX < -.05, right: inputX > .05 }),
            input_mode: packetOpts.input_mode,
            play_mode: packetOpts.play_mode,
            interaction_model: packetOpts.interaction_model,
            tick: BigInt(bot.tick),
            delta: {
                x: dx,
                y: dy,
                z: dz
            },

        })
    } catch (err) {
        bot.emit('error', new Error(`Physics packet send failed: ${err.message}`))
    }

    bot._lastSentPos = entity.position.clone()
}

function _startPhysicsLoop(bot) {
    if (bot._physicsInterval) return
    let extraTicks = 0
    bot._physicsInterval = setInterval(() => {
        try {
            _simulateTick(bot)
            const boost = bot.straightTimerActive && !bot.handUse && !bot.mining ? Math.min(.5, Math.max(0, bot.motion?.runtime?.config.straightTimer || 0)) : 0
            if (!boost) extraTicks = 0
            else { extraTicks += boost; if (extraTicks >= 1) { extraTicks -= 1; _simulateTick(bot) } }
        } catch (err) {
            // A bug in a physicsTick/collision listener is not a connection
            // failure: mark it so the manager records it without stopping the bot.
            if (err && typeof err === 'object') err.physicsTick = true
            bot.emit('error', err)
        }
    }, C.TICK_MS)
}

function _stopPhysicsLoop(bot) {
    if (bot._physicsInterval) {
        clearInterval(bot._physicsInterval)
        bot._physicsInterval = null
    }
}

module.exports = physicsPlugin

