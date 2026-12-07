import React, { useEffect, useRef, useState } from 'react'
import PetApp from '../pet/App'
import TimerApp from '../timer/App'
import TrayMenuApp from '../tray-menu/App'
import type { PetBubbleView } from '@shared/types'
import trayIconUrl from '../../../../assets/tray/icon.png'
import { setWebUiPatch } from './webApi'

const PET_W = 176
const PET_H = 212
const PAD = 16

function clampPos(x: number, y: number): { x: number; y: number } {
  const maxX = Math.max(PAD, window.innerWidth - PET_W - PAD)
  const maxY = Math.max(PAD, window.innerHeight - PET_H - PAD - 32)
  return {
    x: Math.max(PAD, Math.min(x, maxX)),
    y: Math.max(PAD, Math.min(y, maxY))
  }
}

export default function PetOverlay({ trayMenuOpen, panelOpen }: { trayMenuOpen: boolean; panelOpen: boolean }) {
  const [visible, setVisible] = useState(true)
  const [bubble, setBubble] = useState<PetBubbleView>({ content: null, side: 'left', revision: 0 })
  const [pos, setPos] = useState<{ x: number; y: number }>(() =>
    clampPos(window.innerWidth - PET_W - 24, window.innerHeight - PET_H - 48)
  )
  const dragRef = useRef<{
    active: boolean
    moved: boolean
    startX: number
    startY: number
    origX: number
    origY: number
  }>({ active: false, moved: false, startX: 0, startY: 0, origX: 0, origY: 0 })
  const posRef = useRef(pos)
  posRef.current = pos

  useEffect(() => {
    void window.api.getSettings().then((s) => {
      if (typeof s.petX === 'number' && typeof s.petY === 'number') {
        setPos(clampPos(s.petX, s.petY))
      }
    }).catch(() => undefined)

    const offVis = window.api.onPetVisibility(setVisible)
    void window.api.petVisibility().then(setVisible).catch(() => undefined)

    const offBubble = window.api.onBubbleView(setBubble)
    void window.api.bubbleView().then(setBubble).catch(() => undefined)

    const onResize = () => setPos((cur) => clampPos(cur.x, cur.y))
    window.addEventListener('resize', onResize)
    return () => {
      offVis()
      offBubble()
      window.removeEventListener('resize', onResize)
    }
  }, [])

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current
      if (!d.active) return
      const dx = e.clientX - d.startX
      const dy = e.clientY - d.startY
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) d.moved = true
      if (!d.moved) return
      const next = clampPos(d.origX + dx, d.origY + dy)
      setPos(next)
    }
    const onUp = () => {
      const d = dragRef.current
      if (!d.active) return
      d.active = false
      if (d.moved) {
        const finalPos = posRef.current
        void window.api.setSettings({ petX: Math.round(finalPos.x), petY: Math.round(finalPos.y) }).catch(() => undefined)
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [])

  const onHostPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (target?.closest('.ctx-menu') || target?.closest('.web-timer-host')) return
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: posRef.current.x,
      origY: posRef.current.y
    }
  }

  const bubbleSide = pos.x > 260 ? 'left' : 'right'

  return (
    <>
      {visible && (
        <div
          className="web-pet-layer"
          style={{ left: pos.x, top: pos.y }}
          onPointerDown={onHostPointerDown}
        >
          {bubble.content?.text && (
            <div className={`web-bubble-host side-${bubbleSide}`} aria-live="polite">
              <div className="bubble">{bubble.content.text}</div>
            </div>
          )}

          <div className="web-pet-host" title="左键点击互动或拖动，右键打开桌宠菜单">
            <PetApp />
          </div>

          <div className="web-timer-host">
            <TimerApp />
          </div>
        </div>
      )}

      {(!visible || !panelOpen) && (
        <div className="web-tray-launcher">
          {trayMenuOpen && (
            <div className="web-tray-host">
              <TrayMenuApp />
            </div>
          )}
          <button
            type="button"
            className="web-tray-fab"
            onClick={() => setWebUiPatch({ trayMenuOpen: !trayMenuOpen })}
            title="打开货币战争桌宠快捷菜单"
            aria-label="打开货币战争桌宠快捷菜单"
          >
            <img src={trayIconUrl} alt="" />
            <span>{visible ? '桌面菜单' : '唤醒小奇美拉'}</span>
          </button>
        </div>
      )}
    </>
  )
}
