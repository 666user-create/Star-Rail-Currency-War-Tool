/// <reference types="electron-vite/node" />
import { BrowserWindow, screen, type Tray } from 'electron'
import path from 'node:path'

export interface TrayMenuState {
  petHidden: boolean
  quietMode: boolean
  recording: boolean
}

/**
 * 自定义托盘菜单窗口。
 * Windows 原生托盘菜单只能白底系统样式，无法与深蓝金界面统一，因此自绘一个无边框置顶窗口。
 * 行为对齐原生菜单：点击空白/失焦关闭、贴托盘图标弹出、超出屏幕时自动内收。
 */
export class TrayMenuController {
  private window: BrowserWindow | null = null
  private state: TrayMenuState = { petHidden: false, quietMode: false, recording: false }
  private trayBounds: Electron.Rectangle | null = null
  /** 上次量到的卡片真实高度；0 表示还没量过。 */
  private measuredHeight = 0

  constructor(
    private readonly preload: string,
    private readonly loadPage: (win: BrowserWindow, page: string) => void,
    private readonly onAction: (action: string) => void
  ) {}

  update(state: TrayMenuState): void {
    this.state = state
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send('tray:state', this.state)
    }
  }

  getState(): TrayMenuState { return this.state }

  /** 在托盘图标附近弹出；trayBounds 由调用方从 Tray.getBounds() 提供。 */
  show(tray: Tray): void {
    try { this.trayBounds = tray.getBounds() } catch { this.trayBounds = null }
    if (!this.window || this.window.isDestroyed()) this.create()
    if (!this.window) return
    // resizable:false 下窗口最小尺寸 = 创建尺寸（176），只有内容更长时才需要放大。
    if (this.measuredHeight > 176) this.window.setSize(210, this.measuredHeight, false)
    this.applyBounds()
    this.window.webContents.send('tray:state', this.state)
    this.window.showInactive()
    this.window.focus()
    // 渲染完成后校准一次：广告位刚好等于内容高度，卡片才会紧贴托盘图标。
    void this.fitToContent()
  }

  /** 把卡片量到的真实高度记下来，下次弹出直接按这个尺寸摆位，避免先弹再缩的抖动。 */
  private async fitToContent(): Promise<void> {
    const win = this.window
    if (!win || win.isDestroyed()) return
    // React 渲染是异步的，首次量可能还是空的；最多重试几轮（总时长约 600ms）。
    for (let attempt = 0; attempt < 6; attempt++) {
      await new Promise((r) => setTimeout(r, attempt === 0 ? 80 : 100))
      if (!this.window || this.window.isDestroyed()) return
      try {
        const measured: unknown = await this.window.webContents.executeJavaScript(
          `(() => { const el = document.querySelector('.tray-card'); return el ? el.getBoundingClientRect().height : 0 })()`
        )
        const cardHeight = typeof measured === 'number' ? measured : 0
        if (!Number.isFinite(cardHeight) || cardHeight <= 0) continue
        // .tray-root 已无 padding，窗口高度 = 卡片高度
        const target = Math.ceil(cardHeight)
        this.measuredHeight = target
        const { width, height } = this.window.getBounds()
        // resizable:false 下只能变大不能变小（创建尺寸即最小尺寸），
        // 所以只有内容比当前窗口更高时才需要放大。
        if (target <= height) return
        this.window.setSize(width, target, false)
        this.applyBounds()
        return
      } catch { return /* 量不到就保持默认尺寸，功能不受影响 */ }
    }
  }

  hide(): void {
    if (this.window && !this.window.isDestroyed()) this.window.hide()
  }

  isVisible(): boolean {
    return !!this.window && !this.window.isDestroyed() && this.window.isVisible()
  }

  private create(): void {
    this.window = new BrowserWindow({
      width: 210,
      /*
       * 重要：resizable:false 时 Electron 会把「创建时尺寸」当成最小尺寸锁死，
       * 之后 setSize 只能变大不能变小（实测创建 191 后 setSize(210,176) 仍返回 192）。
       * 所以这里就按菜单实际内容给初始高度（5 项 + 分隔线 ≈ 176px），
       * fitToContent 只在内容更长时把它放大，不会出现「窗口比卡片高、菜单离图标远」。
       */
      height: 176,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      transparent: true,
      hasShadow: false,
      webPreferences: { preload: this.preload, contextIsolation: true, nodeIntegration: false, sandbox: false }
    })
    this.loadPage(this.window, 'tray-menu')
    this.window.on('blur', () => this.hide())
    this.window.on('closed', () => { this.window = null })
    // 菜单项点击（ipc-message）只负责关菜单。
    // 具体动作统一交给主进程的 ipcMain.on('tray:action') 处理 ——
    // 之前这里也调了一次 onAction，导致 toggle-pet 被执行两遍
    // （先收起又立刻显示回来，用户看到的就是「点收起反而弹出来」）。
    this.window.webContents.on('ipc-message', (_event, channel, ...args) => {
      if (channel !== 'tray:action') return
      if (String(args[0] ?? '') === 'close') this.hide()
    })
  }

  /** 贴着托盘图标弹出：优先右下，空间不足时自动翻转，保证完整在屏内。 */
  private applyBounds(): void {
    if (!this.window) return
    const { width, height } = this.window.getBounds()
    const anchor = this.trayBounds
    const display = screen.getDisplayNearestPoint(
      anchor ? { x: Math.round(anchor.x + anchor.width / 2), y: Math.round(anchor.y + anchor.height / 2) }
        : screen.getCursorScreenPoint()
    )
    const area = display.workArea
    // .tray-root 自带 6px padding，卡片与实际窗口边缘已有这圈透明留白；
    // 这里只再补 2px 让卡片贴住图标，避免「padding + 额外间距」叠加成明显空隙。
    const GAP = 2
    let x: number
    let y: number
    if (anchor && anchor.width > 0) {
      // 任务栏在下方：菜单向上弹；在上方：向下弹
      const trayCenterX = anchor.x + anchor.width / 2
      x = Math.round(trayCenterX - width + anchor.width / 2)
      y = anchor.y > area.y + area.height / 2 ? anchor.y - height - GAP : anchor.y + anchor.height + GAP
    } else {
      const cursor = screen.getCursorScreenPoint()
      x = Math.round(cursor.x - width + 12)
      y = Math.round(cursor.y - height - 12)
    }
    x = Math.max(area.x + 4, Math.min(x, area.x + area.width - width - 4))
    y = Math.max(area.y + 4, Math.min(y, area.y + area.height - height - 4))
    this.window.setBounds({ x, y, width, height })
  }
}
