import { useQuery } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { useSpacePath } from "@/providers/space";
import { AuditLogPanel } from "../security/audit-log-panel";
import { useTenant } from "./hooks";

export function TenantAuditPage() {
  const t = useTenant();
  const to = useSpacePath();
  const users = useQuery({ queryKey: t.key("security", "users"), queryFn: t.api.security.users, enabled: t.isAdmin });
  if (!t.isAdmin) return <Navigate to={to("/")} replace />;
  return (
    <>
      <PageHeader title="Journal d’audit" description="Historique des actions sensibles de votre restaurant : qui a fait quoi, et quand. Lecture seule." />
      <AuditLogPanel
        queryKey={t.key("audit-logs")}
        fetcher={(q) => t.api.auditLogs(q)}
        authors={users.data?.map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`.trim() || u.email }))}
      />
    </>
  );
}
