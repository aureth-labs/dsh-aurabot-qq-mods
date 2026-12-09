// 动作资源：一段舞就是「每秒几帧、跳多久、怎么晃」。
// 内置几套现成的；主人也可以往 assets/motions/ 里放 JSON，字段和这里一样。

export const PRESETS = {
  sway: {
    name: '摇摆',
    description: '左右晃，肩膀和脑袋轻轻歪，最不挑形象的一支。',
    fps: 12, seconds: 4, bob: 4, sway: 12, tilt: 6, squish: 0.02, pace: 1,
  },
  bounce: {
    name: '蹦迪',
    description: '一跳一跳的，落地时压扁一点，动起来最热闹。',
    fps: 12, seconds: 3, bob: 16, sway: 5, tilt: 2, squish: 0.07, pace: 1,
  },
  step: {
    name: '踏步',
    description: '左右交替踩着拍子跳，歪头幅度最大，节奏感最强。',
    fps: 12, seconds: 4, bob: 14, sway: 22, tilt: 14, squish: 0.08, pace: 2,
  },
  nod: {
    name: '点头',
    description: '小幅度的上下点头，像在跟着节拍应和。',
    fps: 10, seconds: 3, bob: 3, sway: 3, tilt: 1, squish: 0.10, pace: 1,
  },
}

export const MOTION_FIELDS = ['name', 'description', 'fps', 'seconds', 'bob', 'sway', 'tilt', 'squish', 'pace', 'poses']

export function listPresets() {
  return Object.entries(PRESETS).map(([id, p]) => ({ id, name: p.name, description: p.description }))
}

/** 把设置和外部 JSON 合成一份能直接算帧的动作。认不出的字段忽略，数值兜到合理范围。 */
export function resolveMotion(settings = {}, custom = null) {
  const preset = PRESETS[settings.motion] || PRESETS.sway
  const merged = { ...preset, ...(custom || {}) }
  const fps = clamp(number(merged.fps, preset.fps), 4, 24)
  const seconds = clamp(number(merged.seconds, preset.seconds), 1, 10)
  return {
    id: settings.motion || 'sway',
    name: String(merged.name || preset.name).slice(0, 20),
    fps,
    seconds,
    frames: Math.max(2, Math.round(fps * seconds)),
    bob: clamp(number(merged.bob, preset.bob), 0, 60),
    sway: clamp(number(merged.sway, preset.sway), 0, 80),
    tilt: clamp(number(merged.tilt, preset.tilt), 0, 30),
    squish: clamp(number(merged.squish, preset.squish), 0, 0.3),
    // 一拍走几步：1 = 整个循环晃一遍，2 = 晃两遍（踏步）。取整才能首尾接上。
    pace: clamp(Math.round(number(merged.pace, preset.pace)), 1, 4),
    poses: Array.isArray(merged.poses) ? merged.poses.map((n) => Math.max(0, Math.round(number(n, 0)))) : [],
  }
}

/** 把动作算成逐帧的变换参数。第 0 帧和最后一帧接得上，所以能无缝循环。 */
export function frameStates(motion) {
  const states = []
  const total = motion.frames
  const poses = motion.poses.length ? motion.poses : [0]
  for (let i = 0; i < total; i++) {
    const t = i / total
    const phase = t * Math.PI * 2
    const step = phase * (motion.pace || 1)
    const beat = phase * 2
    const poseIndex = poses[Math.floor(t * poses.length) % poses.length]
    states.push({
      index: i,
      poseIndex,
      // 正数是往上、往右
      offsetX: Math.round(motion.sway * Math.sin(step) * 100) / 100,
      offsetY: Math.round(motion.bob * (0.5 - 0.5 * Math.cos(beat)) * 100) / 100,
      rotation: ((motion.tilt * Math.sin(step - 0.6)) * Math.PI) / 180,
      scaleX: 1 + motion.squish * 0.6 * Math.sin(beat),
      scaleY: 1 - motion.squish * Math.sin(beat),
    })
  }
  return states
}

function number(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}
