"use client";

import { useState } from "react";
import {
  ArrowRightIcon,
  BotIcon,
  GlobeIcon,
  MessageSquareReplyIcon,
  SparklesIcon,
  UserPlusIcon,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Section } from "@/components/shared/page-header";
import {
  api,
  errorMessage,
  revalidate,
  useCategoryGrowth,
  useNeurocommentCampaigns,
} from "@/lib/api/hooks";
import type { CategoryView } from "@/lib/api/service";
import type { CategoryModule } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface ModuleDef {
  id: CategoryModule;
  label: string;
  icon: LucideIcon;
  description: string;
  tabs: { value: string; label: string }[];
}

export const MODULES: ModuleDef[] = [
  {
    id: "replies",
    label: "Ответы авторам",
    icon: MessageSquareReplyIcon,
    description:
      "Аккаунты пишут авторам заявок в ЛС или отвечают в чате, AI может продолжать переписку.",
    tabs: [
      { value: "delivery", label: "Ответы: ЛС и чат" },
      { value: "dialogs", label: "Переписка" },
      { value: "chat-activity", label: "Общение в чатах" },
      { value: "reply-rules", label: "Контроль ответов" },
    ],
  },
  {
    id: "bot",
    label: "Бот и группы",
    icon: BotIcon,
    description:
      "Бот присылает найденные сообщения, заявки и ответы в ваши Telegram-группы.",
    tabs: [{ value: "bot", label: "Бот и группы" }],
  },
  {
    id: "neurocommenting",
    label: "Нейрокомментинг",
    icon: SparklesIcon,
    description:
      "Аккаунты оставляют AI-комментарии под постами в выбранных каналах.",
    tabs: [{ value: "neurocommenting", label: "Нейрокомментинг" }],
  },
  {
    id: "invite",
    label: "Инвайтинг",
    icon: UserPlusIcon,
    description:
      "Заинтересованных авторов приглашают в ваш канал или чат: добавлением или ссылкой в ЛС.",
    tabs: [{ value: "invite", label: "Инвайтинг" }],
  },
  {
    id: "vk",
    label: "ВКонтакте",
    icon: GlobeIcon,
    description:
      "Поиск заявок в группах и комментариях ВКонтакте по тем же словам и AI-проверке.",
    tabs: [{ value: "vk", label: "ВКонтакте" }],
  },
];

export const moduleOfTab = (tab: string) =>
  MODULES.find((m) => m.tabs.some((t) => t.value === tab));

type Tone = "success" | "warning" | "muted";

function useModuleStates(
  category: CategoryView,
): Record<CategoryModule, { tone: Tone; text: string }> {
  const { data: growth } = useCategoryGrowth(category.id);
  const { data: campaigns } = useNeurocommentCampaigns();
  const d = category.delivery;
  const campaign = campaigns?.find((c) => c.categoryId === category.id);
  const streams = [
    d.bot.sendKeywords,
    d.bot.sendApplications,
    d.bot.sendReplies,
  ].filter(Boolean).length;
  const invite = growth?.invite;

  return {
    replies: !d.replyEnabled
      ? { tone: "warning", text: "Подключено, но ответы не включены" }
      : d.replyTestMode
        ? { tone: "warning", text: "Тестовый режим" }
        : {
            tone: "success",
            text: category.dialog.enabled
              ? "Отвечает и ведёт переписку"
              : "Отвечает авторам",
          },
    bot: streams
      ? { tone: "success", text: `Отправляет ${streams} из 3 потоков` }
      : { tone: "warning", text: "Ни один поток не выбран" },
    neurocommenting: !campaigns
      ? { tone: "muted", text: "…" }
      : !campaign
        ? { tone: "warning", text: "Создайте проект комментинга" }
        : campaign.enabled
          ? {
              tone: "success",
              text: `${campaign.channels} каналов · ${campaign.sentToday} комм. сегодня`,
            }
          : { tone: "warning", text: "Проект на паузе" },
    invite: !invite
      ? { tone: "muted", text: "…" }
      : invite.enabled ||
          invite.joinActivity.enabled ||
          invite.chatAuthors.enabled
        ? {
            tone: "success",
            text: invite.target ? `Приглашает в ${invite.target}` : "Работает",
          }
        : { tone: "warning", text: "Подключено, но не запущено" },
    vk: !growth
      ? { tone: "muted", text: "…" }
      : growth.vk.enabled
        ? { tone: "success", text: "Ищет заявки ВКонтакте" }
        : { tone: "warning", text: "Подключено, но поиск не запущен" },
  };
}

const toneClass: Record<Tone, string> = {
  success: "text-success",
  warning: "text-warning",
  muted: "text-muted-foreground",
};

export function CategoryModules({
  category,
  onOpenTab,
}: {
  category: CategoryView;
  onOpenTab: (tab: string) => void;
}) {
  const states = useModuleStates(category);
  const [pending, setPending] = useState<CategoryModule | null>(null);
  const [confirmOff, setConfirmOff] = useState<ModuleDef | null>(null);

  async function toggle(m: ModuleDef, on: boolean) {
    setPending(m.id);
    try {
      await api.setCategoryModule(category.id, m.id, on);
      await revalidate(
        "category",
        "categories",
        "category-changes",
        "category-growth",
        "neurocomment-campaigns",
        "neurocomment",
      );
      if (on) {
        toast.success(`«${m.label}» подключено`, {
          description:
            "Настройте функцию и включите её на открывшейся вкладке.",
        });
        onOpenTab(m.tabs[0].value);
      } else {
        toast.success(`«${m.label}» отключено`, {
          description: "Функция остановлена, настройки сохранены.",
        });
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setPending(null);
    }
  }

  return (
    <>
      <Section
        title="Дополнительные функции"
        description="Парсер работает всегда. Остальное подключайте по необходимости: включённая функция появляется в меню категории со своими настройками."
      >
        <ul className="flex flex-col divide-y">
          {MODULES.map((m) => {
            const on = category.modules.includes(m.id);
            const state = states[m.id];
            const id = `module-${m.id}`;
            return (
              <li
                key={m.id}
                className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:gap-4"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span
                    className={cn(
                      "flex size-9 shrink-0 items-center justify-center rounded-lg border",
                      on
                        ? "bg-primary/10 text-primary"
                        : "bg-muted text-muted-foreground",
                    )}
                    aria-hidden
                  >
                    <m.icon className="size-4" />
                  </span>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <label htmlFor={id} className="text-sm font-medium">
                      {m.label}
                    </label>
                    <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
                      {m.description}
                    </p>
                    {on && (
                      <span
                        className={cn(
                          "text-xs font-medium",
                          toneClass[state.tone],
                        )}
                      >
                        {state.text}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3 pl-12 sm:pl-0">
                  {on && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onOpenTab(m.tabs[0].value)}
                    >
                      Настроить
                      <ArrowRightIcon data-icon="inline-end" />
                    </Button>
                  )}
                  <Switch
                    id={id}
                    checked={on}
                    disabled={pending === m.id}
                    onCheckedChange={(v) =>
                      v ? toggle(m, true) : setConfirmOff(m)
                    }
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </Section>

      <ConfirmDialog
        open={confirmOff !== null}
        onOpenChange={(o) => !o && setConfirmOff(null)}
        title={confirmOff ? `Отключить «${confirmOff.label}»?` : ""}
        description="Функция сразу остановится и пропадёт из меню категории. Настройки сохранятся: при повторном подключении их не придётся вводить заново."
        confirmLabel="Отключить"
        destructive
        onConfirm={async () => {
          if (confirmOff) await toggle(confirmOff, false);
          setConfirmOff(null);
        }}
      />
    </>
  );
}

export function ModuleOffNotice({
  module,
  onOpenModules,
}: {
  module: ModuleDef;
  onOpenModules: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-lg border bg-card p-6">
      <div className="flex items-center gap-2">
        <module.icon className="size-4 text-muted-foreground" aria-hidden />
        <span className="text-sm font-medium">
          «{module.label}» не подключено к категории
        </span>
      </div>
      <p className="text-sm text-pretty text-muted-foreground">
        {module.description}
      </p>
      <Button size="sm" onClick={onOpenModules}>
        Перейти к функциям
      </Button>
    </div>
  );
}
