import { useQuery } from "@tanstack/react-query";
import { Field } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { useUrlParam } from "@/lib/use-url-state";
import { AuditLogPanel } from "../../security/audit-log-panel";
import { papi } from "../hooks";
import { TenantPicker } from "../payments/tenant-picker";

/** Journal de la plateforme ; avec un restaurant choisi, journal de ce restaurant. */
export function PlatformAuditPage() {
  const [tenantId, setTenantId] = useUrlParam("restaurant");
  const team = useQuery({ queryKey: ["platform", "users"], queryFn: papi.users.list, enabled: !tenantId });
  const tenantUsers = useQuery({ queryKey: ["platform", "tenant", tenantId, "users"], queryFn: () => papi.tenants.users(tenantId), enabled: !!tenantId });
  const authors = (tenantId ? tenantUsers.data : team.data)?.map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`.trim() || u.email }));
  return (
    <>
      <PageHeader title="Journal d’audit" description="Actions de l’équipe plateforme, ou d’un restaurant en le sélectionnant. Lecture seule." />
      <AuditLogPanel
        queryKey={["platform", "audit-logs", tenantId]}
        fetcher={(q) => (tenantId ? papi.auditLogs.tenant(tenantId, q) : papi.auditLogs.list(q))}
        authors={authors}
        extraFilters={<Field label="Restaurant"><TenantPicker value={tenantId} onChange={setTenantId} placeholder="Plateforme" allowClear /></Field>}
      />
    </>
  );
}

/** Onglet « Journal » de la fiche d'un restaurant. */
export function TenantAuditTab({ tenantId }: { tenantId: string }) {
  const users = useQuery({ queryKey: ["platform", "tenant", tenantId, "users"], queryFn: () => papi.tenants.users(tenantId) });
  return (
    <AuditLogPanel
      queryKey={["platform", "tenant", tenantId, "audit-logs"]}
      fetcher={(q) => papi.auditLogs.tenant(tenantId, q)}
      authors={users.data?.map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`.trim() || u.email }))}
    />
  );
}
