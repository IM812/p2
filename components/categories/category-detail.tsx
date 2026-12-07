"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChartColumnIcon,
  ChevronRightIcon,
  HistoryIcon,
  PauseIcon,
  PlayIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { CategoryScheduleSection } from "./category-schedule";
import { CategoryChatActivitySection } from "./category-chat-activity";
import { CategoryDialogSection } from "./category-dialog";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CategoryAudience } from "./category-audience";
import { CategoryDiagnostics } from "./category-diagnostics";
import { Textarea } from "@/components/ui/textarea";
import { MessagesTable } from "@/components/applications/messages-table";
import { CategoryCatalogChats } from "./category-catalog-chats";
import { RulesTable } from "@/components/filters/rules-table";
import { PromptsWorkspace } from "@/components/prompts/prompts-workspace";
import { ActivityChart, Funnel } from "@/components/shared/activity-chart";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState, ErrorState } from "@/components/shared/data-states";
import { PageBody, PageHeader, Section } from "@/components/shared/page-header";
import { PeriodToggle } from "@/components/shared/period-toggle";
import { DetailList, Mono, RelativeTime } from "@/components/shared/primitives";
import { StatusBadge } from "@/components/shared/status-badge";
import {
  api,
  errorMessage,
  revalidate,
  useActivity,
  useCategory,
  useCategoryChanges,
} from "@/lib/api/hooks";
import { ServiceError, type CategoryView } from "@/lib/api/service";
import { formatDateTime, formatNumber } from "@/lib/format";
import { categoryStatusMeta } from "@/lib/labels";
import type { Period } from "@/lib/types";
import { useSyncUrl } from "@/lib/url-state";
import { CategoryDelivery } from "./category-delivery";
import { CategoryReplyRulesTab } from "./category-reply-rules";
import { CategoryLeadAnalysisTab } from "./category-lead-analysis";
import { CategoryInviteTab } from "./category-invite";
import { CategoryVkTab } from "./category-vk";
import { CategoryReports } from "./category-reports";
import { CategoryKeywords } from "./category-keywords";
import { CategoryNeurocomment } from "./category-neurocomment";
import {
  CategoryModules,
  MODULES,
  ModuleOffNotice,
  moduleOfTab,
} from "./category-modules";
import { CategoryRoles } from "./category-roles";
import type { CategoryModule } from "@/lib/types";
import { cn } from "@/lib/utils";
import { toSlug } from "./create-category-dialog";

interface TabGroup {
  id: string;
  label: string;
  icon: LucideIcon;
  tabs: { value: string; label: string }[];
  /** Connected extra function: shown with a tinted marker so it reads as an add-on, not a core section. */
  module?: boolean;
}

const PARSER_GROUP: TabGroup = {
  id: "parser",
  label: "Парсер",
  icon: SearchIcon,
  tabs: [
    { value: "general", label: "Основное" },
    { value: "keywords", label: "Ключевые и стоп-слова" },
    { value: "prompts", label: "AI-проверка" },
    { value: "chats", label: "Чаты" },
    { value: "rules", label: "Все правила (эксперт)" },
  ],
};
const FUNCTIONS_GROUP: TabGroup = {
  id: "functions",
  label: "Функции",
  icon: SlidersHorizontalIcon,
  tabs: [
    { value: "modules", label: "Подключение" },
    { value: "roles", label: "Аккаунты в функциях" },
  ],
};
const RESULTS_GROUP: TabGroup = {
  id: "results",
  label: "Результаты",
  icon: ChartColumnIcon,
  tabs: [
    { value: "stats", label: "Статистика" },
    { value: "applications", label: "Заявки" },
    { value: "lead-sorting", label: "Сортировка лидов" },
    { value: "audience", label: "Аудитория" },
    { value: "reports", label: "Отчёты" },
    { value: "diagnostics", label: "Диагностика" },
    { value: "history", label: "История изменений" },
  ],
};

const ALL_TABS = [
  PARSER_GROUP,
  FUNCTIONS_GROUP,
  ...MODULES,
  RESULTS_GROUP,
].flatMap((g) => g.tabs.map((t) => t.value));

function tabGroups(modules: CategoryModule[]): TabGroup[] {
  const connected = MODULES.filter((m) => modules.includes(m.id)).map<TabGroup>(
    (m) => ({
      id: m.id,
      label: m.label,
      icon: m.icon,
      tabs: m.tabs,
      module: true,
    }),
  );
  return [PARSER_GROUP, FUNCTIONS_GROUP, ...connected, RESULTS_GROUP];
}

type FieldErrors = Partial<
  Record<
    "name" | "slug" | "dedupe" | "maxPerDay" | "maxPerAuthor" | "contextSize",
    string
  >
>;

const initialForm = (category: CategoryView) => ({
  name: category.name,
  slug: category.slug,
  description: category.description,
  dedupe: String(category.applicationSettings.dedupeWindowHours),
  maxPerDay: String(category.applicationSettings.maxPerChatPerDay),
  maxPerAuthor: String(category.applicationSettings.maxPerAuthorPerDay),
  contextSize: String(category.applicationSettings.contextSize),
});

function GeneralTab({
  category,
  onOpenTab,
}: {
  category: CategoryView;
  onOpenTab: (t: string) => void;
}) {
  const [form, setForm] = useState(() => initialForm(category));
  const [useGlobal, setUseGlobal] = useState(
    category.applicationSettings.useGlobalStopWords,
  );
  const [useContext, setUseContext] = useState(
    category.applicationSettings.useMessageContext,
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);

  const initial = initialForm(category);
  const dirty =
    (Object.keys(initial) as (keyof typeof initial)[]).some(
      (k) => form[k] !== initial[k],
    ) ||
    useGlobal !== category.applicationSettings.useGlobalStopWords ||
    useContext !== category.applicationSettings.useMessageContext;

  const set =
    (k: keyof typeof form) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setForm((f) => ({ ...f, [k]: e.target.value }));
      setErrors((er) => ({ ...er, [k]: undefined }));
    };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const next: FieldErrors = {};
    const dedupe = Number(form.dedupe);
    const maxPerDay = Number(form.maxPerDay);
    const maxPerAuthor = Number(form.maxPerAuthor);
    const contextSize = Number(form.contextSize);
    if (
      !Number.isInteger(maxPerAuthor) ||
      maxPerAuthor < 0 ||
      maxPerAuthor > 1000
    )
      next.maxPerAuthor = "Целое число от 0 до 1000";
    if (
      useContext &&
      (!Number.isInteger(contextSize) || contextSize < 1 || contextSize > 10)
    )
      next.contextSize = "Целое число от 1 до 10";
    if (!form.name.trim()) next.name = "Укажите название категории";
    if (!toSlug(form.slug)) next.slug = "Только латиница, цифры и дефис";
    if (!Number.isInteger(dedupe) || dedupe < 0 || dedupe > 720)
      next.dedupe = "Целое число от 0 до 720";
    if (!Number.isInteger(maxPerDay) || maxPerDay < 0 || maxPerDay > 1000)
      next.maxPerDay = "Целое число от 0 до 1000";
    setErrors(next);
    if (Object.keys(next).length) return;

    setSaving(true);
    try {
      await api.updateCategory(category.id, {
        name: form.name,
        slug: form.slug,
        description: form.description,
        applicationSettings: {
          dedupeWindowHours: dedupe,
          maxPerChatPerDay: maxPerDay,
          maxPerAuthorPerDay: maxPerAuthor,
          useGlobalStopWords: useGlobal,
          useMessageContext: useContext,
          contextSize: useContext
            ? contextSize
            : category.applicationSettings.contextSize,
        },
      });
      await revalidate(
        "category",
        "categories",
        "category-changes",
        "chats",
        "events",
      );
      toast.success("Категория сохранена");
    } catch (err) {
      if (
        err instanceof ServiceError &&
        (err.field === "name" || err.field === "slug")
      )
        setErrors({ [err.field]: err.message });
      else toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const reset = () => {
    setForm(initialForm(category));
    setUseGlobal(category.applicationSettings.useGlobalStopWords);
    setUseContext(category.applicationSettings.useMessageContext);
    setErrors({});
  };

  return (
    <div className="flex flex-col gap-4">
      <ParserSummary category={category} onOpenTab={onOpenTab} />

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Section title="Параметры категории" className="scroll-mt-4">
          <span id="cat-params" className="sr-only" />
          <form onSubmit={save} className="flex flex-col gap-4 p-4" noValidate>
            <FieldGroup>
              <Field data-invalid={!!errors.name || undefined}>
                <FieldLabel htmlFor="cat-name">Название</FieldLabel>
                <Input
                  id="cat-name"
                  value={form.name}
                  onChange={set("name")}
                  aria-invalid={!!errors.name || undefined}
                />
                {errors.name && <FieldError>{errors.name}</FieldError>}
              </Field>
              <Field data-invalid={!!errors.slug || undefined}>
                <FieldLabel htmlFor="cat-slug">
                  Уникальный идентификатор
                </FieldLabel>
                <Input
                  id="cat-slug"
                  value={form.slug}
                  onChange={set("slug")}
                  className="font-mono"
                  aria-invalid={!!errors.slug || undefined}
                />
                {errors.slug ? (
                  <FieldError>{errors.slug}</FieldError>
                ) : (
                  <FieldDescription>
                    Используется во внешних интеграциях и логах.
                  </FieldDescription>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="cat-desc">Описание</FieldLabel>
                <Textarea
                  id="cat-desc"
                  rows={3}
                  value={form.description}
                  onChange={set("description")}
                  placeholder="Какие сообщения ищем в этой категории"
                />
              </Field>
            </FieldGroup>

            <FieldGroup>
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium">Формирование заявок</span>
                <span className="text-xs text-muted-foreground">
                  Ограничения применяются после второй AI-проверки.
                </span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field data-invalid={!!errors.dedupe || undefined}>
                  <FieldLabel htmlFor="cat-dedupe">
                    Окно дедупликации, ч
                  </FieldLabel>
                  <Input
                    id="cat-dedupe"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={720}
                    value={form.dedupe}
                    onChange={set("dedupe")}
                    aria-invalid={!!errors.dedupe || undefined}
                  />
                  {errors.dedupe ? (
                    <FieldError>{errors.dedupe}</FieldError>
                  ) : (
                    <FieldDescription>
                      Повтор от того же автора не создаёт заявку. 0 — выключено.
                    </FieldDescription>
                  )}
                </Field>
                <Field data-invalid={!!errors.maxPerDay || undefined}>
                  <FieldLabel htmlFor="cat-max">
                    Лимит заявок на чат в сутки
                  </FieldLabel>
                  <Input
                    id="cat-max"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={1000}
                    value={form.maxPerDay}
                    onChange={set("maxPerDay")}
                    aria-invalid={!!errors.maxPerDay || undefined}
                  />
                  {errors.maxPerDay ? (
                    <FieldError>{errors.maxPerDay}</FieldError>
                  ) : (
                    <FieldDescription>0 — без ограничения.</FieldDescription>
                  )}
                </Field>
                <Field data-invalid={!!errors.maxPerAuthor || undefined}>
                  <FieldLabel htmlFor="cat-max-author">
                    Лимит заявок на автора в сутки
                  </FieldLabel>
                  <Input
                    id="cat-max-author"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={1000}
                    value={form.maxPerAuthor}
                    onChange={set("maxPerAuthor")}
                    aria-invalid={!!errors.maxPerAuthor || undefined}
                  />
                  {errors.maxPerAuthor ? (
                    <FieldError>{errors.maxPerAuthor}</FieldError>
                  ) : (
                    <FieldDescription>
                      Отсекает перекупщиков с разными текстами. 0 — без
                      ограничения. Исключения —{" "}
                      <Link
                        href="/guard?tab=exempt"
                        className="text-primary hover:underline"
                      >
                        список «Без лимита»
                      </Link>
                      .
                    </FieldDescription>
                  )}
                </Field>
              </div>
              <Field orientation="horizontal">
                <Switch
                  id="cat-global-stop"
                  checked={useGlobal}
                  onCheckedChange={(v) => setUseGlobal(!!v)}
                />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor="cat-global-stop">
                    Общие стоп-слова
                  </FieldLabel>
                  <FieldDescription>
                    Проверять{" "}
                    <Link
                      href="/guard?tab=stop-words"
                      className="text-primary hover:underline"
                    >
                      общий список
                    </Link>{" "}
                    до правил категории. Авторы из чёрного списка отсеиваются
                    всегда.
                  </FieldDescription>
                </div>
              </Field>
              <Field orientation="horizontal">
                <Switch
                  id="cat-context"
                  checked={useContext}
                  onCheckedChange={(v) => setUseContext(!!v)}
                />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor="cat-context">
                    Контекст переписки
                  </FieldLabel>
                  <FieldDescription>
                    Передавать AI и в заявку сообщение, на которое ответил
                    автор, и предыдущие сообщения чата за последний час. Тогда
                    «а сколько стоит?» после «нужен дизайн логотипа»
                    распознаётся как заявка.
                  </FieldDescription>
                </div>
              </Field>
              {useContext && (
                <Field
                  data-invalid={!!errors.contextSize || undefined}
                  className="sm:max-w-64"
                >
                  <FieldLabel htmlFor="cat-context-size">
                    Предыдущих сообщений в контексте
                  </FieldLabel>
                  <Input
                    id="cat-context-size"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={10}
                    value={form.contextSize}
                    onChange={set("contextSize")}
                    aria-invalid={!!errors.contextSize || undefined}
                  />
                  {errors.contextSize ? (
                    <FieldError>{errors.contextSize}</FieldError>
                  ) : (
                    <FieldDescription>
                      От 1 до 10. Рекомендуем 3–5.
                    </FieldDescription>
                  )}
                </Field>
              )}
            </FieldGroup>

            <div className="flex items-center gap-2">
              <Button type="submit" disabled={!dirty || saving}>
                {saving && <Spinner data-icon="inline-start" />}
                Сохранить
              </Button>
              {dirty && (
                <Button type="button" variant="ghost" onClick={reset}>
                  Отменить изменения
                </Button>
              )}
            </div>
          </form>
        </Section>
        <div id="cat-schedule" className="scroll-mt-4">
          <CategoryScheduleSection category={category} />
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-dashed bg-card p-4 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-medium">
            Дополнительные функции:{" "}
            {category.modules.length
              ? `подключено ${category.modules.length} из ${MODULES.length}`
              : "не подключены"}
          </span>
          <span className="text-xs leading-relaxed text-pretty text-muted-foreground">
            {category.modules.length
              ? MODULES.filter((m) => category.modules.includes(m.id))
                  .map((m) => m.label)
                  .join(" · ")
              : "Ответы авторам, бот и группы, нейрокомментинг, инвайтинг и ВКонтакте включаются тумблерами."}
          </span>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="self-start sm:self-auto"
          onClick={() => onOpenTab("modules")}
        >
          Управлять функциями
          <ChevronRightIcon data-icon="inline-end" />
        </Button>
      </div>
    </div>
  );
}

function ParserSummary({
  category,
  onOpenTab,
}: {
  category: CategoryView;
  onOpenTab: (t: string) => void;
}) {
  const cells: {
    label: string;
    value: React.ReactNode;
    hint: string;
    tab?: string;
    warn?: boolean;
  }[] = [
    {
      label: "Мониторинг",
      value: <StatusBadge meta={categoryStatusMeta[category.status]} />,
      hint:
        category.status === "active"
          ? "Новые сообщения обрабатываются"
          : "Сообщения не обрабатываются",
    },
    {
      label: "Чаты",
      value:
        category.chatScope === "all"
          ? "Все чаты"
          : `${formatNumber(category.activeChatsCount)} из ${formatNumber(category.chatsCount)}`,
      hint:
        category.chatScope === "all"
          ? "Все чаты всех аккаунтов"
          : "в мониторинге",
      tab: "chats",
      warn: category.chatScope !== "all" && category.activeChatsCount === 0,
    },
    {
      label: "Ключевые слова",
      value: formatNumber(category.keywordsCount),
      hint: category.keywordsCount
        ? `в ${category.rulesCount} правилах`
        : "Добавьте слова для поиска",
      tab: "keywords",
      warn: category.keywordsCount === 0,
    },
    {
      label: "За 7 дней",
      value: `${formatNumber(category.applications7d)} заявок`,
      hint: `из ${formatNumber(category.received7d)} сообщений`,
      tab: "stats",
    },
  ];
  return (
    <ul className="grid gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2 xl:grid-cols-4">
      {cells.map((c) => {
        const body = (
          <>
            <span className="text-xs text-muted-foreground">{c.label}</span>
            <span
              className={cn(
                "text-lg font-semibold tabular",
                c.warn && "text-warning",
              )}
            >
              {c.value}
            </span>
            <span className="text-xs text-muted-foreground">{c.hint}</span>
          </>
        );
        return (
          <li key={c.label} className="flex bg-card">
            {c.tab ? (
              <button
                type="button"
                onClick={() => onOpenTab(c.tab!)}
                className="flex flex-1 flex-col items-start gap-1 p-4 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                {body}
              </button>
            ) : (
              <div className="flex flex-1 flex-col items-start gap-1 p-4">
                {body}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function StatsTab({ category }: { category: CategoryView }) {
  const [period, setPeriod] = useState<Period>("7d");
  const { data: activity } = useActivity({ categoryId: category.id }, period);
  return (
    <div className="grid items-start gap-4 xl:grid-cols-3">
      <Section
        title="Сообщения категории"
        className="xl:col-span-2"
        actions={<PeriodToggle value={period} onChange={setPeriod} />}
        bodyClassName="p-3"
      >
        <ActivityChart series={activity?.series} height={240} />
      </Section>
      <div className="flex flex-col gap-4">
        <Section
          title="Воронка обработки"
          description="Сообщения из чатов категории за выбранный период"
        >
          <Funnel funnel={activity?.funnel} />
        </Section>
        <Section title="Сведения">
          <div className="p-4">
            <DetailList
              items={[
                {
                  label: "Идентификатор",
                  value: (
                    <Mono className="text-foreground">{category.slug}</Mono>
                  ),
                },
                { label: "Создана", value: formatDateTime(category.createdAt) },
                {
                  label: "Изменена",
                  value: <RelativeTime iso={category.updatedAt} />,
                },
              ]}
            />
          </div>
        </Section>
      </div>
    </div>
  );
}

function HistoryTab({ categoryId }: { categoryId: string }) {
  const { data, error, isLoading, mutate } = useCategoryChanges(categoryId);
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />;
  if (isLoading && !data) return <Skeleton className="h-64 w-full" />;
  const items = [...(data ?? [])].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <Section
      title="История изменений"
      description="Изменения параметров, правил и промптов категории"
    >
      {items.length === 0 ? (
        <div className="p-4">
          <EmptyState
            icon={HistoryIcon}
            title="Изменений пока нет"
            description="Здесь появятся правки названия, статуса, правил и промптов."
          />
        </div>
      ) : (
        <ol className="flex flex-col divide-y">
          {items.map((c) => (
            <li
              key={c.id}
              className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-baseline sm:gap-4"
            >
              <time
                dateTime={c.at}
                className="shrink-0 text-xs text-muted-foreground tabular sm:w-36"
              >
                {formatDateTime(c.at)}
              </time>
              <span className="min-w-0 flex-1 text-sm text-pretty">
                {c.summary}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {c.author}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

export function CategoryDetail({
  id,
  initialTab,
}: {
  id: string;
  initialTab: string;
}) {
  const router = useRouter();
  const { data: category, error, mutate } = useCategory(id);
  // Old links (?tab=delivery from bot widgets) keep working: module tabs stay addressable even when not connected.
  const [tab, setTab] = useState(
    ALL_TABS.includes(initialTab) ? initialTab : "general",
  );
  const groups = tabGroups(category?.modules ?? []);
  const tabModule = moduleOfTab(tab);
  const moduleOff =
    !!category && !!tabModule && !category.modules.includes(tabModule.id);
  const group: TabGroup =
    groups.find((g) => g.tabs.some((t) => t.value === tab)) ??
    (tabModule
      ? {
          id: tabModule.id,
          label: tabModule.label,
          icon: tabModule.icon,
          tabs: tabModule.tabs,
          module: true,
        }
      : PARSER_GROUP);
  const [promptsDirty, setPromptsDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [toggling, setToggling] = useState(false);
  useSyncUrl({ tab: tab === "general" ? undefined : tab });

  function changeTab(next: string) {
    if (tab === "prompts" && promptsDirty && next !== "prompts") {
      setPendingTab(next);
      return;
    }
    setTab(next);
  }

  async function toggleStatus() {
    if (!category) return;
    setToggling(true);
    try {
      const next = category.status === "active" ? "paused" : "active";
      await api.updateCategory(category.id, { status: next });
      await revalidate(
        "category",
        "categories",
        "category-changes",
        "overview",
        "events",
      );
      toast.success(
        next === "active"
          ? "Категория активирована"
          : "Категория приостановлена",
        {
          description:
            next === "paused"
              ? "Новые сообщения из её чатов не будут обрабатываться."
              : undefined,
        },
      );
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setToggling(false);
    }
  }

  if (error) {
    return (
      <PageBody>
        <ErrorState
          error={error}
          onRetry={() => mutate()}
          title="Категория не загружена"
        />
        <Button
          variant="outline"
          className="self-start"
          render={<Link href="/categories" />}
          nativeButton={false}
        >
          К списку категорий
        </Button>
      </PageBody>
    );
  }

  return (
    <>
      <PageHeader
        crumbs={[
          { label: "Категории", href: "/categories" },
          { label: category?.name ?? "…" },
        ]}
        title={category ? category.name : <Skeleton className="h-6 w-56" />}
        meta={
          category && <StatusBadge meta={categoryStatusMeta[category.status]} />
        }
        description={
          category ? category.description || "Описание не задано" : undefined
        }
        actions={
          category && (
            <>
              <Button
                variant="outline"
                onClick={toggleStatus}
                disabled={toggling}
              >
                {toggling ? (
                  <Spinner data-icon="inline-start" />
                ) : category.status === "active" ? (
                  <PauseIcon data-icon="inline-start" />
                ) : (
                  <PlayIcon data-icon="inline-start" />
                )}
                {category.status === "active"
                  ? "Приостановить"
                  : "Активировать"}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Удалить категорию"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2Icon />
              </Button>
            </>
          )
        }
      />
      <PageBody>
        {!category ? (
          <Skeleton className="h-96 w-full" />
        ) : (
          <Tabs
            value={tab}
            onValueChange={(v) => changeTab(String(v))}
            className="gap-4"
          >
            <div className="flex flex-col gap-2">
              <nav
                aria-label="Разделы категории"
                className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0"
              >
                <ul className="flex w-max items-center gap-1 rounded-xl border bg-muted/40 p-1 md:w-auto md:flex-wrap">
                  {groups.map((g, i) => {
                    const active = g.id === group.id;
                    const firstModule = g.module && !groups[i - 1]?.module;
                    const afterModules = !g.module && groups[i - 1]?.module;
                    return (
                      <li key={g.id} className="flex items-center gap-1">
                        {(firstModule || afterModules) && (
                          <span
                            aria-hidden
                            className="mx-1 h-5 w-px bg-border"
                          />
                        )}
                        <button
                          type="button"
                          aria-current={active ? "true" : undefined}
                          onClick={() => !active && changeTab(g.tabs[0].value)}
                          className={cn(
                            "flex h-8 items-center gap-2 rounded-lg px-3 text-[13px] whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            active
                              ? "bg-card font-medium text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <g.icon
                            aria-hidden
                            className={cn(
                              "size-4",
                              active ? "text-primary" : "",
                            )}
                          />
                          {g.label}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </nav>
              {group.tabs.length > 1 && !moduleOff && (
                <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
                  <TabsList
                    variant="line"
                    className="border-b md:h-auto md:w-full md:flex-wrap md:justify-start"
                  >
                    {group.tabs.map((t) => (
                      <TabsTrigger
                        key={t.value}
                        value={t.value}
                        className="px-2.5 text-[13px] md:h-8"
                      >
                        {t.label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </div>
              )}
            </div>
            {moduleOff && tabModule ? (
              <ModuleOffNotice
                module={tabModule}
                onOpenModules={() => changeTab("modules")}
              />
            ) : (
              <>
                <TabsContent value="modules">
                  <CategoryModules category={category} onOpenTab={changeTab} />
                </TabsContent>
                <TabsContent value="stats">
                  <StatsTab category={category} />
                </TabsContent>
                <TabsContent value="general">
                  <GeneralTab
                    key={`${category.updatedAt}-${category.name}-${category.slug}`}
                    category={category}
                    onOpenTab={changeTab}
                  />
                </TabsContent>
                <TabsContent value="roles">
                  <CategoryRoles
                    key={category.updatedAt}
                    category={category}
                    onOpenTab={changeTab}
                  />
                </TabsContent>
                <TabsContent value="delivery">
                  <CategoryDelivery
                    key={category.updatedAt}
                    category={category}
                    view="replies"
                    onOpenTab={changeTab}
                  />
                </TabsContent>
                <TabsContent value="bot">
                  <CategoryDelivery
                    key={category.updatedAt}
                    category={category}
                    view="bot"
                    onOpenTab={changeTab}
                  />
                </TabsContent>
                <TabsContent value="reply-rules">
                  <CategoryReplyRulesTab
                    key={category.updatedAt}
                    category={category}
                  />
                </TabsContent>
                <TabsContent value="lead-sorting">
                  <CategoryLeadAnalysisTab category={category} />
                </TabsContent>
                <TabsContent value="invite">
                  <CategoryInviteTab category={category} />
                </TabsContent>
                <TabsContent value="vk">
                  <CategoryVkTab category={category} />
                </TabsContent>
                <TabsContent value="dialogs">
                  <CategoryDialogSection category={category} />
                </TabsContent>
                <TabsContent value="chat-activity">
                  <CategoryChatActivitySection category={category} />
                </TabsContent>
                <TabsContent value="chats">
                  <CategoryCatalogChats category={category} />
                </TabsContent>
                <TabsContent value="keywords">
                  <CategoryKeywords
                    categoryId={category.id}
                    onOpenRules={() => changeTab("rules")}
                  />
                </TabsContent>
                <TabsContent value="rules" className="flex flex-col gap-3">
                  <p className="text-sm text-muted-foreground text-pretty">
                    Экспертный режим: все правила категории в одной таблице —
                    тип, режим совпадения, приоритет, привязка к одному чату и
                    включение по отдельности. Для простого редактирования
                    списков используйте{" "}
                    <button
                      type="button"
                      className="text-primary hover:underline"
                      onClick={() => changeTab("keywords")}
                    >
                      «Ключевые и стоп-слова»
                    </button>
                    .
                  </p>
                  <div className="overflow-hidden rounded-lg border bg-card">
                    <RulesTable fixedCategoryId={category.id} />
                  </div>
                </TabsContent>
                <TabsContent value="prompts" keepMounted>
                  <PromptsWorkspace
                    category={category}
                    onDirtyChange={setPromptsDirty}
                  />
                </TabsContent>
                <TabsContent value="neurocommenting">
                  <CategoryNeurocomment category={category} />
                </TabsContent>
                <TabsContent value="applications">
                  <div className="overflow-hidden rounded-lg border bg-card">
                    <MessagesTable fixed={{ categoryId: category.id }} />
                  </div>
                </TabsContent>
                <TabsContent value="audience">
                  <CategoryAudience category={category} />
                </TabsContent>
                <TabsContent value="diagnostics">
                  <CategoryDiagnostics
                    category={category}
                    onOpenTab={changeTab}
                  />
                </TabsContent>
                <TabsContent value="reports">
                  <CategoryReports category={category} />
                </TabsContent>
                <TabsContent value="history">
                  <HistoryTab categoryId={category.id} />
                </TabsContent>
              </>
            )}
          </Tabs>
        )}
      </PageBody>

      <ConfirmDialog
        open={pendingTab !== null}
        onOpenChange={(o) => !o && setPendingTab(null)}
        title="Есть несохранённые изменения промптов"
        description="Черновики сохранятся, пока открыта страница, но не будут применены к обработке, пока вы не сохраните новую версию."
        confirmLabel="Перейти без сохранения"
        onConfirm={async () => {
          if (pendingTab) setTab(pendingTab);
          setPendingTab(null);
        }}
      />

      {category && (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          destructive
          title={`Удалить категорию «${category.name}»?`}
          description={
            <>
              {category.chatsCount > 0
                ? `${category.chatsCount} чат(ов) останутся без категории и перестанут обрабатываться. `
                : ""}
              Будут удалены {category.rulesCount} правил фильтрации и оба
              AI-промпта. Заявки и журнал событий сохранятся. Действие нельзя
              отменить.
            </>
          }
          confirmLabel="Удалить категорию"
          onConfirm={async () => {
            const res = await api.deleteCategory(category.id);
            router.push("/categories");
            await revalidate(
              "categories",
              "chats",
              "rules",
              "overview",
              "events",
            );
            toast.success(`Категория «${category.name}» удалена`, {
              description: res.unassignedChats
                ? `${res.unassignedChats} чат(ов) ожидают назначения категории.`
                : undefined,
            });
          }}
        />
      )}
    </>
  );
}
