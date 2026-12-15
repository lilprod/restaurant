import type { AuditLogEntry, AuditLogList } from "@restaurant/api-client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight, ScrollText, SearchX, X } from "lucide-react";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DataTable, Pagination, type Column } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Field } from "@/components/ui/field";
import { Input, NativeSelect } from "@/components/ui/input";
import { auditActionLabel, auditEntityLabel } from "@/lib/labels";
import { formatDateTime } from "@/lib/format";
import { useUrlParam } from "@/lib/use-url-state";

export const AUDIT_PAGE_SIZE = 20;
export interface AuditQuery { action?: string; entity?: string; userId?: string; from?: string; to?: string; page: number; pageSize: number }
export interface AuthorOption { id: string; name: string }

/** Familles d'actions (préfixe) proposées dans le filtre. */
const ACTION_FAMILIES: [string, string][] = [
  ["security.", "Sécurité"], ["order.", "Commandes"], ["payment.", "Paiements"], ["register.", "Caisse"], ["reservation", "Réservations"],
  ["inventory.", "Stock"], ["purchase.", "Achats"], ["staff.", "Personnel"], ["delivery.", "Livraisons"], ["review.", "Avis"],
  ["report.", "Rapports"], ["customer.", "Clients"], ["tenant.", "Restaurants"], ["plan.", "Offres"], ["registration.", "Inscriptions"],
];

/** Clés dont la valeur ne doit jamais s'afficher (défense en profondeur : l'API n'en écrit pas). */
const SENSITIVE = /token|secret|password|hash|code/i;
function safeMetadata(m: unknown): Record<string, unknown> | null {
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const entries = Object.entries(m as Record<string, unknown>).filter(([k]) => !SENSITIVE.test(k) || k === "sinceRotationSeconds");
  return entries.length ? Object.fromEntries(entries) : null;
}
const fmt = (v: unknown) => (typeof v === "object" && v !== null ? JSON.stringify(v) : String(v ?? "—"));

function Details({ entry }: { entry: AuditLogEntry }) {
  const meta = safeMetadata(entry.metadata);
  if (!meta && !entry.ip) return <span className="text-muted-foreground">—</span>;
  return (
    <details className="group text-xs">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" /> Détail
      </summary>
      <dl className="mt-2 grid max-w-md grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {entry.ip && (<><dt className="text-muted-foreground">ip</dt><dd className="break-all font-mono">{entry.ip}</dd></>)}
        {meta && Object.entries(meta).map(([k, v]) => (<React.Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd className="break-words font-mono">{fmt(v)}</dd></React.Fragment>))}
      </dl>
    </details>
  );
}

const authorOf = (e: AuditLogEntry) => e.user?.name || e.user?.email || "Système";

/** Journal d'audit en lecture seule : filtres dans l'URL, tableau paginé, détail repliable. */
export function AuditLogPanel({ queryKey, fetcher, authors, extraFilters, enabled = true }: {
  queryKey: readonly unknown[];
  fetcher: (q: AuditQuery) => Promise<AuditLogList>;
  authors?: AuthorOption[];
  /** Filtres propres à un espace (ex. restaurant côté plateforme), affichés avant les autres. */
  extraFilters?: React.ReactNode;
  enabled?: boolean;
}) {
  const [action, setAction] = useUrlParam("action");
  const [entity, setEntity] = useUrlParam("entite");
  const [userId, setUserId] = useUrlParam("auteur");
  const [from, setFrom] = useUrlParam("du");
  const [to, setTo] = useUrlParam("au");
  const [pageStr, setPage] = useUrlParam("page", "1");
  const page = Math.max(1, Number(pageStr) || 1);
  const q: AuditQuery = { action: action || undefined, entity: entity.trim() || undefined, userId: userId || undefined, from: from || undefined, to: to || undefined, page, pageSize: AUDIT_PAGE_SIZE };
  const list = useQuery({ queryKey: [...queryKey, q], queryFn: () => fetcher(q), placeholderData: keepPreviousData, enabled });
  const filtered = !!(action || entity || userId || from || to);
  const clear = () => { setAction(null); setEntity(null); setUserId(null); setFrom(null); setTo(null); };

  const columns: Column<AuditLogEntry>[] = [
    { key: "date", header: "Date", cell: (e) => <span className="whitespace-nowrap font-mono text-xs tabular">{formatDateTime(e.createdAt)}</span> },
    { key: "author", header: "Auteur", cell: (e) => <span className="block max-w-[200px] truncate" title={e.user?.email}>{authorOf(e)}</span> },
    { key: "action", header: "Action", cell: (e) => <span title={e.action}>{auditActionLabel(e.action)}</span> },
    { key: "entity", header: "Entité", hideOnMobile: true, cell: (e) => <span className="text-muted-foreground">{auditEntityLabel(e.entity)}</span> },
    { key: "detail", header: "Détail", cell: (e) => <Details entry={e} /> },
  ];

  return (
    <>
      <Card className="mb-4 p-4">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-6">
          {extraFilters}
          <Field label="Action">
            <NativeSelect value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="">Toutes</option>
              {ACTION_FAMILIES.map(([p, l]) => <option key={p} value={p}>{l}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Entité"><Input value={entity} placeholder="Ex. Order" onChange={(e) => setEntity(e.target.value)} /></Field>
          <Field label="Auteur">
            <NativeSelect value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Tous</option>
              {authors?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </NativeSelect>
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:col-span-2 xl:col-span-2">
            <Field label="Du"><Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="Au"><Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        </div>
        {filtered && <div className="mt-3 flex justify-end"><Button size="sm" variant="ghost" onClick={clear}><X /> Effacer les filtres</Button></div>}
      </Card>
      {list.isError ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : (
        <DataTable
          caption="Journal d'audit"
          rows={list.data?.items}
          loading={list.isLoading}
          columns={columns}
          rowKey={(e) => e.id}
          mobileCard={(e) => (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{auditActionLabel(e.action)}</span>
                <span className="font-mono text-xs text-muted-foreground">{formatDateTime(e.createdAt)}</span>
              </div>
              <p className="truncate text-xs text-muted-foreground">{authorOf(e)} · {auditEntityLabel(e.entity)}</p>
              <Details entry={e} />
            </div>
          )}
          empty={filtered
            ? <EmptyState icon={<SearchX />} title="Aucune entrée pour ces filtres" action={<Button variant="secondary" onClick={clear}>Effacer les filtres</Button>} />
            : <EmptyState icon={<ScrollText />} title="Journal vide" description="Les actions sensibles (annulations, paiements, sécurité…) apparaîtront ici." />}
          footer={list.data && list.data.total > AUDIT_PAGE_SIZE ? <Pagination page={page} pageSize={AUDIT_PAGE_SIZE} total={list.data.total} onPage={(p) => setPage(String(p))} /> : undefined}
        />
      )}
    </>
  );
}
