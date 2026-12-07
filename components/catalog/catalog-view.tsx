"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  DownloadIcon,
  EllipsisIcon,
  FileSpreadsheetIcon,
  LibraryIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { toast } from "sonner";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import {
  EmptyState,
  ErrorState,
  TableSkeletonRows,
} from "@/components/shared/data-states";
import { Mono, RelativeTime } from "@/components/shared/primitives";
import { StatusDot } from "@/components/shared/status-badge";
import {
  FilterSelect,
  SearchInput,
  TablePagination,
  Toolbar,
} from "@/components/shared/table-controls";
import {
  api,
  errorMessage,
  revalidate,
  useCatalogPage,
  useExtraChats,
  useJoinQueue,
} from "@/lib/api/hooks";
import { AccountName } from "@/components/accounts/account-name";
import { JoinQueuePanel } from "./join-queue-panel";
import { useAccountOptions, useCategoryOptions } from "@/lib/api/options";
import type {
  CatalogChatView,
  CatalogQuery,
  CatalogState,
} from "@/lib/api/service";
import { catalogStateMeta } from "@/lib/labels";
import { AddCatalogDialog } from "./add-catalog-dialog";
import { CatalogSheet } from "./catalog-sheet";
import { ExtraChatsPanel } from "./extra-chats-panel";
import { TaxonomyPanel } from "./taxonomy-panel";
import { BulkAttachButton } from "./bulk-attach-button";
import { useChatTaxonomy } from "@/lib/api/hooks";

const STATE_OPTIONS = (Object.keys(catalogStateMeta) as CatalogState[]).map(
  (s) => ({ value: s, label: catalogStateMeta[s].label }),
);
const COLS = 5;

function csvCell(value: string | number | null | undefined) {
  const s = value == null ? "" : String(value);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCatalogCsv(chats: CatalogChatView[]) {
  const header = [
    "Аккаунт",
    "Категория аккаунта",
    "Чат",
    "Ссылка",
    "Категория чата",
    "Состояние",
    "Вступил",
    "Вышел / исключён",
    "Последняя проверка",
    "Попыток",
    "Ошибка",
  ];
  const rows: (string | number | null)[][] = [];
  for (const c of chats) {
    const title = c.title ?? c.username ?? c.link;
    if (c.assignments.length === 0) {
      rows.push(["— без аккаунта —", null, title, c.link, c.categoryName, null, null, null, null, null, null]);
      continue;
    }
    for (const a of c.assignments) {
      rows.push([
        a.accountName,
        a.accountCategory,
        title,
        c.link,
        c.categoryName,
        catalogStateMeta[a.state].label,
        a.joinedAt,
        a.leftAt,
        a.checkedAt,
        a.attempts,
        a.lastError,
      ]);
    }
  }
  rows.sort((x, y) => String(x[0]).localeCompare(String(y[0]), "ru") || String(x[2]).localeCompare(String(y[2]), "ru"));
  const csv = "\uFEFF" + [header, ...rows].map((r) => r.map(csvCell).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `catalog-by-account-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function lastChecked(chat: CatalogChatView) {
  const times = chat.assignments
    .map((a) => a.checkedAt)
    .filter((t): t is string => !!t);
  return times.length ? times.sort().at(-1)! : null;
}

export function CatalogView() {
  const [query, setQueryState] = useState<CatalogQuery>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const setQuery = (update: (q: CatalogQuery) => CatalogQuery) => {
    setQueryState(update);
    setPage(1);
  };
  const pageData = useCatalogPage(query, page, pageSize);
  const { error, isLoading, mutate } = pageData;
  const data = pageData.data?.items;
  const total = pageData.data?.total ?? 0;
  const { data: taxonomy } = useChatTaxonomy();
  const accountOptions = useAccountOptions();
  const accounts = useMemo(
    () => [{ value: "none", label: "Без аккаунта" }, ...accountOptions],
    [accountOptions],
  );
  const orphans = useCatalogPage({ accountId: "none" }, 1, 0);
  const orphanCount = orphans.data?.total ?? 0;
  const categories = useCategoryOptions();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<CatalogChatView | null>(null);
  const [deleting, setDeleting] = useState<CatalogChatView | null>(null);
  const [busy, setBusy] = useState<"sync" | "import" | "export" | null>(null);
  const [tab, setTab] = useState("catalog");
  const extras = useExtraChats();
  const extraCount = extras.data?.length;
  const extraNew = extras.data?.filter((c) => c.isNew).length ?? 0;
  const queue = useJoinQueue();
  // Kicked chats re-enter the queue when auto-rejoin is on; they are shown on
  // the "Исключён" card, so the badge counts only first-time joins like the card.
  const rejoinCount = queue.data?.autoRejoinKicked
    ? queue.data.accounts.reduce((n, a) => n + a.kicked, 0)
    : 0;
  const queuedCount = queue.data
    ? queue.data.accounts.reduce((n, a) => n + a.queued, 0) - rejoinCount
    : undefined;

  const totals = pageData.data?.stateTotals ?? {
    joined: 0,
    pending: 0,
    kicked: 0,
    failed: 0,
  };

  // Cards show the same account-wide numbers as the join queue tab; the
  // filtered catalog list only adds a secondary "в выборке" figure.
  const globalTotals = useMemo(() => {
    const q = queue.data;
    if (!q) return null;
    const t: Record<CatalogState, number> = { joined: 0, pending: 0, kicked: 0, failed: 0 };
    for (const a of q.accounts) {
      t.joined += a.joined;
      t.pending += a.queued - (q.autoRejoinKicked ? a.kicked : 0);
      t.kicked += a.kicked;
      t.failed += a.failed;
    }
    return t;
  }, [queue.data]);

  const filtersActive = Object.values(query).some(
    (v) => v !== undefined && v !== "" && v !== "all",
  );

  async function syncNow() {
    setBusy("sync");
    try {
      const r = await api.reconcileCatalogNow();
      await revalidate("catalog", "chats");
      toast.success(
        r.queued
          ? `Сверка запущена для аккаунтов: ${r.queued}`
          : "Сверка уже в очереди",
      );
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function exportCsv() {
    setBusy("export");
    try {
      exportCatalogCsv(await api.listCatalog(query));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function importExisting() {
    setBusy("import");
    try {
      const r = await api.importChatsToCatalog();
      await revalidate("catalog");
      toast.success(
        `Импорт завершён: новых чатов ${r.added}, связей с аккаунтами ${r.linked}`,
      );
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  // An editing snapshot stays in sync with background refreshes.
  const editingLive = editing
    ? (data?.find((c) => c.id === editing.id) ?? editing)
    : null;

  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {(Object.keys(catalogStateMeta) as CatalogState[]).map((s) => (
          <div
            key={s}
            className="flex flex-col gap-1 rounded-lg border bg-card px-4 py-3"
          >
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <StatusDot tone={catalogStateMeta[s].tone} />
              {catalogStateMeta[s].label}
            </dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {globalTotals ? globalTotals[s] : data && !filtersActive ? totals[s] : "—"}
              {filtersActive && data && (
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  в выборке {totals[s]}
                </span>
              )}
              {!filtersActive && s === "kicked" && rejoinCount > 0 && (
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  вернутся сами
                </span>
              )}
            </dd>
          </div>
        ))}
        <div className="col-span-2 flex flex-col gap-1 rounded-lg border bg-card px-4 py-3 md:col-span-1">
          <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <StatusDot tone={extraNew ? "warning" : "neutral"} />
            Лишние чаты
          </dt>
          <dd className="text-2xl font-semibold tabular-nums">
            {extraCount ?? "—"}
            {extraNew > 0 && (
              <span className="ml-2 text-sm font-normal text-muted-foreground">
                новых {extraNew}
              </span>
            )}
          </dd>
        </div>
      </dl>

      <Tabs
        value={tab}
        onValueChange={(v) => setTab(String(v))}
        className="gap-4"
      >
        <TabsList variant="line" className="border-b">
          <TabsTrigger value="catalog" className="px-2.5 text-[13px]">
            Каталог
          </TabsTrigger>
          <TabsTrigger value="queue" className="px-2.5 text-[13px]">
            Очередь вступлений{queuedCount ? ` · ${queuedCount}` : ""}
          </TabsTrigger>
          <TabsTrigger value="extra" className="px-2.5 text-[13px]">
            Лишние{extraCount ? ` · ${extraCount}` : ""}
          </TabsTrigger>
          <TabsTrigger value="taxonomy" className="px-2.5 text-[13px]">
            Теги и регионы
          </TabsTrigger>
        </TabsList>
        <TabsContent value="taxonomy">
          <TaxonomyPanel />
        </TabsContent>
        <TabsContent value="queue">
          <JoinQueuePanel onAdd={() => setAdding(true)} />
        </TabsContent>
        <TabsContent value="extra">
          <ExtraChatsPanel />
        </TabsContent>
        <TabsContent value="catalog" className="flex flex-col gap-4">
          {orphanCount > 0 && query.accountId !== "none" && (
            <Alert variant="destructive">
              <AlertTriangleIcon />
              <AlertTitle>
                Чатов без аккаунта: {orphanCount}
              </AlertTitle>
              <AlertDescription>
                Эти чаты есть в каталоге, но ни один аккаунт за ними не закреплён — в них никто не вступит. Откройте чат и выберите аккаунты.
              </AlertDescription>
              <AlertAction>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setQuery((q) => ({ ...q, accountId: "none" }))}
                >
                  Показать
                </Button>
              </AlertAction>
            </Alert>
          )}
          <div className="overflow-hidden rounded-lg border bg-card">
            <Toolbar>
              <SearchInput
                value={query.search ?? ""}
                onChange={(v) =>
                  setQuery((q) => ({ ...q, search: v || undefined }))
                }
                placeholder="Поиск по названию, ссылке, заметке"
                className="w-full sm:w-72"
              />
              <FilterSelect
                label="Состояние"
                value={query.state === "all" ? undefined : query.state}
                onChange={(v) =>
                  setQuery((q) => ({
                    ...q,
                    state: v as CatalogState | undefined,
                  }))
                }
                options={STATE_OPTIONS}
                allLabel="Все состояния"
              />
              <FilterSelect
                label="Аккаунт"
                value={query.accountId === "all" ? undefined : query.accountId}
                onChange={(v) => setQuery((q) => ({ ...q, accountId: v }))}
                options={accounts}
                allLabel="Все аккаунты"
              />
              <FilterSelect
                label="Категория"
                value={
                  query.categoryId === "all" ? undefined : query.categoryId
                }
                onChange={(v) => setQuery((q) => ({ ...q, categoryId: v }))}
                options={categories}
                allLabel="Все категории"
              />
              {taxonomy && taxonomy.tags.length > 0 && (
                <FilterSelect
                  label="Тег"
                  value={query.tagId === "all" ? undefined : query.tagId}
                  onChange={(v) => setQuery((q) => ({ ...q, tagId: v }))}
                  options={[
                    { value: "none", label: "Без тегов" },
                    ...taxonomy.tags.map((t) => ({ value: t.id, label: `${t.name} · ${t.chats}` })),
                  ]}
                  allLabel="Все теги"
                />
              )}
              {taxonomy && taxonomy.regions.length > 0 && (
                <FilterSelect
                  label="Регион"
                  value={query.regionId === "all" ? undefined : query.regionId}
                  onChange={(v) => setQuery((q) => ({ ...q, regionId: v }))}
                  options={[
                    { value: "none", label: "Без региона" },
                    ...taxonomy.regions.map((r) => ({ value: r.id, label: `${r.name} · ${r.chats}` })),
                  ]}
                  allLabel="Все регионы"
                />
              )}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {(query.tagId || query.regionId || query.search) && (
                  <BulkAttachButton query={query} total={total} categories={categories} />
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={exportCsv}
                  disabled={!total || busy !== null}
                >
                  {busy === "export" ? <Spinner /> : <FileSpreadsheetIcon />}
                  Выгрузить CSV
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={importExisting}
                  disabled={busy !== null}
                >
                  {busy === "import" ? <Spinner /> : <DownloadIcon />}
                  Импорт текущих чатов
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={syncNow}
                  disabled={busy !== null}
                >
                  {busy === "sync" ? <Spinner /> : <RefreshCwIcon />}
                  Сверить сейчас
                </Button>
                <Button size="sm" onClick={() => setAdding(true)}>
                  <PlusIcon />
                  Добавить чаты
                </Button>
              </div>
            </Toolbar>

            {error ? (
              <div className="p-4">
                <ErrorState error={error} onRetry={() => mutate()} />
              </div>
            ) : !isLoading && data?.length === 0 ? (
              <EmptyState
                icon={LibraryIcon}
                title={
                  query.search ||
                  query.state ||
                  query.accountId ||
                  query.categoryId
                    ? "Ничего не найдено"
                    : "Каталог пуст"
                }
                description="Добавьте ссылки на чаты и выберите аккаунты — система сама вступит и будет следить, чтобы аккаунты оставались в чатах. Или импортируйте чаты, в которых аккаунты уже состоят."
                action={
                  <Button onClick={() => setAdding(true)}>
                    <PlusIcon />
                    Добавить чаты
                  </Button>
                }
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Чат</TableHead>
                    <TableHead className="hidden md:table-cell">
                      Категория
                    </TableHead>
                    <TableHead className="hidden sm:table-cell">Аккаунты</TableHead>
                    <TableHead className="hidden lg:table-cell">
                      Проверено
                    </TableHead>
                    <TableHead className="w-10">
                      <span className="sr-only">Действия</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isLoading && !data ? (
                    <TableSkeletonRows cols={COLS} />
                  ) : (
                    data?.map((chat) => (
                      <TableRow
                        key={chat.id}
                        className="cursor-pointer"
                        onClick={() => setEditing(chat)}
                      >
                        <TableCell className="max-w-72 max-sm:w-full max-sm:max-w-0">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="truncate font-medium">
                              {chat.title ?? chat.username ?? "Ещё не вступали"}
                            </span>
                            <Mono className="truncate text-xs text-muted-foreground">
                              {chat.link.replace(/^https:\/\//, "")}
                            </Mono>
                            {chat.note && (
                              <span className="truncate text-xs text-muted-foreground">
                                {chat.note}
                              </span>
                            )}
                            {(chat.region || chat.tags.length > 0) && (
                              <span className="flex flex-wrap gap-1 pt-0.5">
                                {chat.region && (
                                  <span className="rounded-sm bg-primary/10 px-1.5 text-[11px] text-primary">
                                    {chat.region.name}
                                  </span>
                                )}
                                {chat.tags.map((t) => (
                                  <span key={t.id} className="rounded-sm bg-muted px-1.5 text-[11px] text-muted-foreground">
                                    {t.name}
                                  </span>
                                ))}
                              </span>
                            )}
                            <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground sm:hidden">
                              {chat.assignments.length === 0
                                ? "Аккаунты не назначены"
                                : chat.assignments.map((a) => (
                                    <span key={a.accountId} className="inline-flex max-w-full items-center gap-1.5">
                                      <StatusDot tone={catalogStateMeta[a.state].tone} />
                                      <span className="truncate">
                                        {a.accountName}
                                        {a.accountCategory ? ` (${a.accountCategory})` : ""} ·{" "}
                                        {catalogStateMeta[a.state].label.toLowerCase()}
                                      </span>
                                    </span>
                                  ))}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="hidden md:table-cell">
                          {chat.categoryName ?? (
                            <span className="text-muted-foreground">
                              Без категории
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">
                          {chat.assignments.length === 0 ? (
                            <span className="text-sm text-muted-foreground">
                              Не назначены
                            </span>
                          ) : (
                            <ul className="flex flex-wrap gap-1.5">
                              {chat.assignments.map((a) => (
                                <li key={a.accountId}>
                                  <Tooltip>
                                    <TooltipTrigger
                                      render={
                                        <span className="inline-flex h-6 items-center gap-1.5 rounded-sm border bg-background px-1.5 text-xs" />
                                      }
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <StatusDot
                                        tone={catalogStateMeta[a.state].tone}
                                      />
                                      <AccountName
                                        name={a.accountName}
                                        category={a.accountCategory}
                                        className="max-w-44"
                                      />
                                    </TooltipTrigger>
                                    <TooltipContent className="max-w-64">
                                      {catalogStateMeta[a.state].label}
                                      {a.lastError ? ` — ${a.lastError}` : ""}
                                    </TooltipContent>
                                  </Tooltip>
                                </li>
                              ))}
                            </ul>
                          )}
                        </TableCell>
                        <TableCell className="hidden text-sm text-muted-foreground lg:table-cell">
                          {lastChecked(chat) ? (
                            <RelativeTime iso={lastChecked(chat)} />
                          ) : (
                            "Не проверялось"
                          )}
                        </TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`Действия с чатом ${chat.title ?? chat.link}`}
                                />
                              }
                            >
                              <EllipsisIcon />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-52">
                              <DropdownMenuGroup>
                                <DropdownMenuItem
                                  onClick={() => setEditing(chat)}
                                >
                                  <PencilIcon />
                                  Изменить
                                </DropdownMenuItem>
                              </DropdownMenuGroup>
                              <DropdownMenuSeparator />
                              <DropdownMenuGroup>
                                <DropdownMenuItem
                                  variant="destructive"
                                  onClick={() => setDeleting(chat)}
                                >
                                  <Trash2Icon />
                                  Удалить из каталога
                                </DropdownMenuItem>
                              </DropdownMenuGroup>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            )}
            {total > 0 && (
              <TablePagination
                page={page}
                pageSize={pageSize}
                total={total}
                onPageChange={setPage}
                onPageSizeChange={(size) => {
                  setPageSize(size);
                  setPage(1);
                }}
                pageSizes={[25, 50, 100, 200]}
              />
            )}
          </div>
        </TabsContent>
      </Tabs>

      <AddCatalogDialog open={adding} onOpenChange={setAdding} />
      <CatalogSheet
        chat={editingLive}
        onOpenChange={(o) => !o && setEditing(null)}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Удалить чат из каталога?"
        description="Система перестанет следить за этим чатом. Аккаунты останутся в нём, сообщения продолжат обрабатываться."
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.deleteCatalogChat(deleting.id);
            await revalidate("catalog");
            toast.success("Чат удалён из каталога");
            setDeleting(null);
          } catch (err) {
            toast.error(errorMessage(err));
          }
        }}
      />
    </div>
  );
}
