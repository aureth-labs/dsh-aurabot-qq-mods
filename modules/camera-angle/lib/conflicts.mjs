// 机位内部的矛盾检查。
//
// 这一层是这个模块存在的主要理由：模型画不出来，多数时候不是它不会，是要求本身就打架。
// 要正侧脸、又要双眼都看着镜头，等于让人把脖子拧九十度——图出来就是那个扭头的样子。
// 所以先把矛盾挑出来，给两条都能走的路，别让它硬凑。

/**
 * @returns {{ severity: 'error' | 'warn', code: string, message: string, fix: string }[]}
 */
export function checkConflicts({ azimuth, elevation, framing, gaze }) {
  const out = []
  if (!azimuth) return out

  // 一、正侧 / 背面 + 看镜头
  if (azimuth.id === 'profile' && gaze?.id === 'camera') {
    out.push({
      severity: 'warn',
      code: 'profile-eye-contact',
      message: '正侧机位同时要求看镜头，等于让她把脖子拧九十度。',
      fix: '要么改成「四分之三侧」再看镜头（只拧四十五度，能站得住）；要么保留正侧、改成不看镜头。',
    })
  }
  if (azimuth.id === 'back' && gaze?.id === 'camera') {
    out.push({
      severity: 'error',
      code: 'back-eye-contact',
      message: '背面机位还要看镜头，就是扭头一百八十度——这种图出来脖子一定是断的。',
      fix: '背面就别要脸。要脸就换四分之三侧。',
    })
  }

  // 二、顶拍 + 全身
  if (elevation?.id === 'top' && (framing?.id === 'full' || framing?.id === 'wide')) {
    out.push({
      severity: 'warn',
      code: 'top-down-full-body',
      message: '正上方垂直往下还要全身，人会缩成一个点，腿也量不出来。',
      fix: '顶拍配半身或特写；要全身就把机位放低到俯拍（35 度）。',
    })
  }

  // 三、仰拍 + 特写
  if (elevation?.id === 'low' && framing?.id === 'close') {
    out.push({
      severity: 'warn',
      code: 'low-angle-closeup',
      message: '仰拍贴脸特写，下巴和鼻孔会占掉小半张脸。',
      fix: '特写用平视；想要气场就把景别放成半身再仰拍。',
    })
  }

  // 四、远景 + 特写同开
  if (framing?.id === 'wide' && gaze?.id === 'closed') {
    out.push({
      severity: 'warn',
      code: 'wide-closed-eyes',
      message: '远景里闭眼，等于闭不闭都看不出来，白写。',
      fix: '远景只交代环境，别写眼睛状态。',
    })
  }

  return out
}

/** 有没有拦路的错。warn 不拦，只提示。 */
export function hasBlocker(conflicts) {
  return conflicts.some((c) => c.severity === 'error')
}

/** 把矛盾渲染成给人看的几行。 */
export function renderConflicts(conflicts) {
  if (!conflicts.length) return ''
  return conflicts
    .map((c) => `${c.severity === 'error' ? '画不出来' : '会别扭'}：${c.message}\n  改法：${c.fix}`)
    .join('\n')
}
