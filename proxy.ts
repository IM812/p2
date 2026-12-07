import { NextResponse, type NextRequest } from 'next/server'
import { ADMIN_COOKIE, isAdminAuthConfigured, isCrossSiteWrite, verifySessionToken } from '@/lib/server/admin-auth'

export function proxy(req: NextRequest) {
  if (req.nextUrl.pathname.startsWith('/api/') && isCrossSiteWrite(req)) {
    return NextResponse.json({ error: 'Запрос с чужого сайта отклонён', code: 'forbidden' }, { status: 403 })
  }
  // Without ADMIN_PASSWORD the API itself answers 503 with a configuration error, so pages still render and explain why.
  if (!isAdminAuthConfigured()) return NextResponse.next()
  if (verifySessionToken(req.cookies.get(ADMIN_COOKIE)?.value)) return NextResponse.next()

  if (req.nextUrl.pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'Требуется вход в панель', code: 'unauthorized' }, { status: 401 })
  }
  const url = req.nextUrl.clone()
  url.pathname = '/login'
  url.search = req.nextUrl.pathname === '/' ? '' : `?next=${encodeURIComponent(req.nextUrl.pathname + req.nextUrl.search)}`
  return NextResponse.redirect(url)
}

export const config = {
  // api/cron checks CRON_SECRET or the admin session itself; api/agent checks the local agent token.
  matcher: ['/((?!login|api/auth|api/health|api/cron|api/agent|_next/static|_next/image|favicon.ico|icon|apple-icon|.*\\.(?:png|svg|jpg|ico|webp)$).*)'],
}
