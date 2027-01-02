import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import { initSparkle } from 'electron-release-kit/main'
import type { Sparkle, SparkleEvent } from 'electron-release-kit/main'
import { log, isWin, isMac } from '@common/utils'
import { mainOn } from '@common/mainIpc'
import { isExistWindow, sendEvent } from './index'
import { WIN_MAIN_RENDERER_EVENT_NAME } from '@common/ipcNames'

autoUpdater.logger = log
autoUpdater.autoDownload = false
// autoUpdater.forceDevUpdateConfig = true
// autoUpdater.autoDownload = false

// let isFirstCheckedUpdate = true

log.info('App starting...')


// -------------------------------------------------------------------
// Open a window that displays the version
//
// THIS SECTION IS NOT REQUIRED
//
// This isn't required for auto-updates to work, but it's easier
// for the app to show a window than to have to click "About" to see
// that updates are working.
// -------------------------------------------------------------------
// let win

function sendStatusToWindow(text: string) {
  log.info(text)
  // ipcMain.send('message', text)
}


// -------------------------------------------------------------------
// Auto updates
//
// For details about these events, see the Wiki:
// https://github.com/electron-userland/electron-builder/wiki/Auto-Update#events
//
// The app doesn't need to listen to any events except `update-downloaded`
//
// Uncomment any of the below events to listen for them.  Also,
// look in the previous section to see them being used.
// -------------------------------------------------------------------
// autoUpdater.on('checking-for-update', () => {
// })
// autoUpdater.on('update-available', (ev, info) => {
// })
// autoUpdater.on('update-not-available', (ev, info) => {
// })
// autoUpdater.on('error', (ev, err) => {
// })
// autoUpdater.on('download-progress', (ev, progressObj) => {
// })
// autoUpdater.on('update-downloaded', (ev, info) => {
//   // Wait 5 seconds, then quit and install
//   // In your application, you don't need to wait 5 seconds.
//   // You could call autoUpdater.quitAndInstall(); immediately
//   // setTimeout(function() {
//   // autoUpdater.quitAndInstall()
//   // }, 5000)

// })

interface WaitEvent {
  type: string
  info: any
}

// let waitEvent: WaitEvent[] = []
const handleSendEvent = (action: WaitEvent) => {
  if (isExistWindow()) {
    setTimeout(() => { // 延迟发送事件，过早发送可能渲染进程还没启动完成
      sendEvent(action.type, action.info)
    }, 1000)
  }
}


// -------------------------------------------------------------------
// macOS Sparkle 更新（electron-release-kit）
//
// 仅当 mac 包嵌入了 Sparkle 桥（sparkle.available）才走这条路径；Windows / Linux /
// 未打包的 dev（bridge-missing）走下方 electron-updater 原逻辑，行为不变。
// 事件与操作映射依据 book/plans/2026-12-30-erk-sparkleonly-integration.md 的 Design 节。
// -------------------------------------------------------------------

// 当前 Sparkle 实例；不可用（非 mac / 无桥）时为 null，走 electron-updater
let sparkle: Sparkle | null = null
// ready-to-install 自动应答后 Sparkle 会立即终止应用去安装，此标志让 before-quit 拦一次退出：
// 应用继续运行，等用户下一次正常退出时才真正安装（对齐 Windows 的 autoInstallOnAppQuit 体验）
let blockSparkleTerminateOnce = false
// 当前待安装项是否已应答过；只有 found.stage == 'installing'（上次没装完）路径会保持 false，
// 此时「立即重启更新」需要补一次应答
let sparkleAccepted = false
// 下载进度采样：Sparkle 不报速度，按相邻两帧自算；解压阶段沿用最后一帧的包大小
let lastReceivedBytes = 0
let lastProgressTime = 0
let lastExpectedBytes = 0

const handleSparkleEvent = (event: SparkleEvent) => {
  if (sparkle == null) return
  switch (event.type) {
    case 'found':
      // 新一轮检查：重置进度采样
      lastReceivedBytes = 0
      lastProgressTime = 0
      lastExpectedBytes = 0
      log.info(`Sparkle found update: ${event.version} (stage: ${event.stage ?? 'not-downloaded'})`)
      // 弹窗的版本说明由渲染层另行拉 version.json 展示，这里只给版本号，releaseNotes 留空
      handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_available, info: { version: event.version } })
      sparkleAccepted = false
      if (event.stage == 'installing') {
        // 上次安装在应用退出前没完成：当「已就绪」等用户确认，不自动应答——此时应答会立即退出安装
        handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_downloaded, info: { version: event.version } })
      } else if (global.lx.appSetting['common.tryAutoUpdate']) {
        // 对齐 electron-updater 的 autoDownload 语义：自动应答一次开始下载（downloaded 阶段只是解压，很快）
        sparkleAccepted = sparkle.acceptUpdate()
      }
      break
    case 'not-found':
      handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_not_available, info: {} })
      break
    case 'download-progress': {
      // 首帧算不出速度给 0，之后按相邻采样估算
      const now = Date.now()
      const bytesPerSecond = lastProgressTime == 0
        ? 0
        : Math.max(0, (event.receivedBytes - lastReceivedBytes) / ((now - lastProgressTime) / 1000))
      lastReceivedBytes = event.receivedBytes
      lastProgressTime = now
      lastExpectedBytes = event.expectedBytes
      handleSendEvent({
        type: WIN_MAIN_RENDERER_EVENT_NAME.update_progress,
        info: {
          percent: event.percent,
          transferred: event.receivedBytes,
          total: event.expectedBytes,
          bytesPerSecond,
        },
      })
      break
    }
    case 'extraction-progress':
      // 渲染层按「百分比 + 字节」展示进度，解压阶段沿用下载时的包大小、速度置 0，属零改动下的折中显示
      handleSendEvent({
        type: WIN_MAIN_RENDERER_EVENT_NAME.update_progress,
        info: {
          percent: event.percent,
          transferred: lastExpectedBytes,
          total: lastExpectedBytes,
          bytesPerSecond: 0,
        },
      })
      break
    case 'downloaded':
      // 尚未验签（验签失败会直接 cycle-finished），不发事件，等 ready-to-install
      log.info(`Sparkle update downloaded: ${event.version}`)
      break
    case 'ready-to-install':
      log.info(`Sparkle update ready to install: ${event.version}`)
      handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_downloaded, info: { version: event.version } })
      // 立即自动应答进入「关程序自动装」；Sparkle 随即终止应用，由 before-quit 拦一次
      sparkleAccepted = sparkle.acceptUpdate()
      if (sparkleAccepted) blockSparkleTerminateOnce = true
      break
    case 'will-install':
      // Sparkle 即将替换应用并重启，此时只应做同步收尾，lx 无需收尾，记日志即可
      log.info(`Sparkle will install: ${event.version}`)
      break
    case 'cycle-finished':
      // 只在出错（验签失败 / 带错误消息）时告知渲染层；not-found 之后的正常收尾不发，避免误报
      if (event.signature) {
        log.error('Sparkle update signature check failed')
        handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_error, info: 'signature' })
      } else if (event.message != null) {
        log.error(`Sparkle update error: ${event.message}`)
        handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_error, info: event.message })
      } else {
        log.info('Sparkle update cycle finished')
      }
      break
  }
}

const setupSparkleUpdate = () => {
  if (!isMac) return false
  // initSparkle 失败绝不抛异常：未打包的 dev（bridge-missing）等场景自动回落 electron-updater
  sparkle = initSparkle({ ui: 'custom', onEvent: handleSparkleEvent })
  if (!sparkle.available) {
    log.info(`Sparkle unavailable (${sparkle.reason || 'unknown'}), fallback to electron-updater`)
    sparkle = null
    return false
  }

  // 拦一次自动应答触发的终止：应用继续运行，Sparkle 在旁等待，直到下一次正常退出才安装。
  // app.ts 的 before-quit 刚把 isSkipTrayQuit 置真，必须复位，否则本会话关窗口会真的退出而不是收进托盘；
  // 本监听后注册、后执行，复位即生效
  app.on('before-quit', event => {
    if (!blockSparkleTerminateOnce) return
    event.preventDefault()
    blockSparkleTerminateOnce = false
    global.lx.isSkipTrayQuit = false
    log.info('Sparkle install postponed: waiting for next app quit')
  })

  mainOn(WIN_MAIN_RENDERER_EVENT_NAME.update_check, () => {
    if (sparkle == null) return
    if (sparkle.checkForUpdates()) return
    // 上一会话未结束：先取消暂存询问/进行中的下载再重试一次，仍失败才报错，
    // 避免渲染层卡在「检查更新中」
    sparkle.cancelUpdate()
    if (sparkle.checkForUpdates()) return
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_error, info: 'failed' })
  })

  mainOn(WIN_MAIN_RENDERER_EVENT_NAME.update_download_update, () => {
    if (sparkle == null) return
    // not-downloaded 阶段开始下载，downloaded 阶段直接解压
    sparkleAccepted = sparkle.acceptUpdate()
    if (!sparkleAccepted) {
      // 无可应答项（典型：弹窗显示的是官方 version.json 的版本而 Sparkle 没有这个包），
      // 报错让渲染层退出「下载更新中」状态
      handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_error, info: 'failed' })
    }
  })

  mainOn(WIN_MAIN_RENDERER_EVENT_NAME.quit_update, () => {
    if (sparkle == null) return
    blockSparkleTerminateOnce = false
    global.lx.isSkipTrayQuit = true
    // installing 路径尚未应答过：补一次应答，Sparkle 会立即继续安装并退出
    if (!sparkleAccepted) sparkle.acceptUpdate()
    // 沿用原 1s 延迟，等渲染层弹窗关完
    setTimeout(() => {
      app.quit()
    }, 1000)
  })

  return true
}

export default () => {
  // initSparkle 必须在 app.whenReady 之后调用：本函数经 registerModules 调用，天然满足
  if (setupSparkleUpdate()) return

  autoUpdater.on('checking-for-update', () => {
    sendStatusToWindow('Checking for update...')
  })
  autoUpdater.on('update-available', info => {
    sendStatusToWindow('Update available.')
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_available, info })
  })
  autoUpdater.on('update-not-available', info => {
    sendStatusToWindow('Update not available.')
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_not_available, info })
  })
  autoUpdater.on('error', err => {
    sendStatusToWindow('Error in auto-updater.')
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_error, info: err.message })
  })
  autoUpdater.on('download-progress', progressObj => {
    let log_message = `Download speed: ${progressObj.bytesPerSecond}`
    log_message = `${log_message} - Downloaded ${progressObj.percent}%`
    log_message = `${log_message} (progressObj.transferred/${progressObj.total})`
    sendStatusToWindow(log_message)
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_progress, info: progressObj })
  })
  autoUpdater.on('update-downloaded', info => {
    sendStatusToWindow('Update downloaded.')
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_downloaded, info })
  })

  mainOn(WIN_MAIN_RENDERER_EVENT_NAME.update_check, () => {
    console.log('check')
    checkUpdate()
  })

  mainOn(WIN_MAIN_RENDERER_EVENT_NAME.update_download_update, () => {
    if (!autoUpdater.isUpdaterActive()) return
    void autoUpdater.downloadUpdate()
  })

  mainOn(WIN_MAIN_RENDERER_EVENT_NAME.quit_update, () => {
    global.lx.isSkipTrayQuit = true

    setTimeout(() => {
      autoUpdater.quitAndInstall(true, true)
    }, 1000)
  })
}

const checkUpdate = () => {
  // if (!isFirstCheckedUpdate) {
  //   if (waitEvent.length) {
  //     waitEvent.forEach((event, index) => {
  //       setTimeout(() => { // 延迟发送事件，过早发送可能渲染进程还没启动完成
  //         sendEvent(event.type, event.info)
  //       }, 2000 * (index + 1))
  //     })
  //     waitEvent = []
  //   }
  //   return
  // }
  // isFirstCheckedUpdate = false

  // 由于集合安装包中不包含win arm版，这将会导致arm版更新失败
  if (isWin && process.arch.includes('arm')) {
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_error, info: 'failed' })
  } else {
    autoUpdater.autoDownload = global.lx.appSetting['common.tryAutoUpdate']
    void autoUpdater.checkForUpdates()
  }
}
