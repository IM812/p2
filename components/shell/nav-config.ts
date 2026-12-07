import {
  ActivityIcon,
  DatabaseIcon,
  ListFilterIcon,
  RssIcon,
  FolderKanbanIcon,
  HeartPulseIcon,
  InboxIcon,
  StoreIcon,
  UserPlusIcon,
  LayoutDashboardIcon,
  MessageCircleMoreIcon,
  MessagesSquareIcon,
  NetworkIcon,
  Repeat2Icon,
  ReplyAllIcon,
  ScrollTextIcon,
  ServerIcon,
  SettingsIcon,
  ShieldBanIcon,
  ThumbsUpIcon,
  TrendingUpIcon,
  UserRoundCogIcon,
  UsersRoundIcon,
  type LucideIcon,
} from 'lucide-react'

export interface NavItem {
  href: string
  label: string
  icon: LucideIcon
  /** Other routes that live under this item, e.g. sub-tabs rendered as separate pages. */
  also?: string[]
}

export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: 'Работа',
    items: [
      { href: '/', label: 'Обзор', icon: LayoutDashboardIcon },
      { href: '/applications', label: 'Заявки', icon: InboxIcon },
      { href: '/lead-sorting', label: 'Сортировка лидов', icon: ListFilterIcon },
    ],
  },
  {
    label: 'Источники',
    items: [
      { href: '/accounts', label: 'Универсальные аккаунты', icon: UserRoundCogIcon },
      { href: '/account-health', label: 'Здоровье аккаунтов', icon: HeartPulseIcon },
      { href: '/lolz', label: 'Покупка аккаунтов', icon: StoreIcon },
      { href: '/nodes', label: 'Ноды', icon: ServerIcon },
      { href: '/chats', label: 'Чаты', icon: MessagesSquareIcon, also: ['/catalog', '/discovery'] },
    ],
  },
  {
    label: 'Обработка',
    items: [
      { href: '/categories', label: 'Категории', icon: FolderKanbanIcon },
      { href: '/guard', label: 'Авторы и стоп-слова', icon: ShieldBanIcon },
      { href: '/quality', label: 'Качество заявок', icon: ThumbsUpIcon },
      { href: '/neurocommenting', label: 'Нейрокомментинг', icon: MessageCircleMoreIcon },
      { href: '/inviting', label: 'Инвайтинг', icon: UserPlusIcon },
      { href: '/provocations', label: 'Провокатор', icon: ReplyAllIcon },
      { href: '/boost', label: 'Раскачка каналов', icon: TrendingUpIcon },
      { href: '/reposts', label: 'Автопостинг каналов', icon: Repeat2Icon },
      { href: '/bases', label: 'Базы и рассылки', icon: DatabaseIcon },
      { href: '/vk', label: 'ВКонтакте', icon: RssIcon },
    ],
  },
  {
    label: 'Система',
    items: [
      { href: '/system', label: 'Схема системы', icon: NetworkIcon },
      { href: '/events', label: 'Журнал событий', icon: ScrollTextIcon },
      { href: '/settings', label: 'Настройки', icon: SettingsIcon },
      { href: '/admins', label: 'Администраторы', icon: UsersRoundIcon },
    ],
  },
]

export const ActivityMark = ActivityIcon

const matches = (pathname: string, href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`))

export function isActive(pathname: string, href: string, also: string[] = []) {
  return matches(pathname, href) || also.some((h) => matches(pathname, h))
}
