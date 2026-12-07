import { ImageResponse } from 'next/og'

export const size = { width: 180, height: 180 }
export const contentType = 'image/png'

const radar = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M32 32 L32 12 A20 20 0 0 1 49.32 22 Z" fill="#fff" fill-opacity=".28"/>
  <circle cx="32" cy="32" r="20" fill="none" stroke="#fff" stroke-width="3.5"/>
  <circle cx="32" cy="32" r="10" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="3"/>
  <line x1="32" y1="32" x2="49.32" y2="22" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/>
  <circle cx="32" cy="32" r="3.5" fill="#fff"/>
  <circle cx="40" cy="19" r="4" fill="#F7B844" stroke="#0A5E5C" stroke-width="1.5"/>
</svg>`

// iOS rounds the corners itself, so the background fills the whole square.
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'linear-gradient(135deg, #17968F, #0A5E5C)' }}>
        <img src={`data:image/svg+xml;base64,${Buffer.from(radar).toString('base64')}`} width={150} height={150} alt="" />
      </div>
    ),
    size,
  )
}
