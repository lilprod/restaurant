import { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { StorageService } from "../src/storage/storage.service";
import { asPlatform, createApp, login, resetDb, seedPlatform } from "./helpers";

const PW = "Cigale-Bleue74";
const V = "/api/v1";
const S = `${V}/tenant/staff`;

describe("RGPD du personnel : export et anonymisation (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let root: string;
  let tenantId: string;
  let otherTenantId: string;
  const tok: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
  const raw = <T>(fn: (tx: PrismaClient) => Promise<T>) => asPlatform(prisma, fn);

  const makeTenant = async (slug: string, planId: string) => {
    const res = await api().post(`${V}/platform/tenants`).set({ Authorization: `Bearer ${root}` }).send({
      name: slug, slug, email: `contact@${slug}.tg`, planId, admin: { firstName: "Ama", lastName: "Koffi", email: `admin@${slug}.tg`, password: PW },
    });
    expect(res.status).toBe(201);
    await raw((tx) => tx.user.updateMany({ where: { tenantId: res.body.id }, data: { mustChangePassword: false } }));
    return res.body.id as string;
  };
  const tenantLogin = async (slug: string, email: string, password = PW) => {
    const r = await api().post(`${V}/tenant/auth/login`).send({ tenantSlug: slug, email, password });
    return { token: r.body.accessToken as string, status: r.status };
  };
  const addStaff = async (who: string, role: string, adminTok = "admin", slug = "brasserie") => {
    const res = await api().post(S).set(as(adminTok)).send({ email: `${who}@${slug}.tg`, firstName: who, lastName: "Test", phone: `+22890${Math.floor(100000 + Math.random() * 899999)}`, role });
    expect(res.status).toBe(201);
    ids[who] = res.body.id;
    await raw((tx) => tx.user.updateMany({ where: { id: res.body.id }, data: { mustChangePassword: false } }));
    const l = await tenantLogin(slug, `${who}@${slug}.tg`, res.body.temporaryPassword);
    expect(l.status).toBe(200);
    tok[who] = l.token;
  };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: process.env.TEST_ADMIN_DATABASE_URL });
    await resetDb(prisma);
    const seed = await seedPlatform(prisma);
    await prisma.plan.update({ where: { id: seed.pro.id }, data: { features: { staff: true } } });
    app = await createApp();
    root = (await login(app, "root@test.local")).body.accessToken;
    tenantId = await makeTenant("brasserie", seed.pro.id);
    otherTenantId = await makeTenant("voisin", seed.pro.id);
    tok.admin = (await tenantLogin("brasserie", "admin@brasserie.tg")).token;
    tok.other = (await tenantLogin("voisin", "admin@voisin.tg")).token;
    ids.admin = (await raw((tx) => tx.user.findFirstOrThrow({ where: { tenantId, role: "ADMIN" } }))).id;
    ids.otherAdmin = (await raw((tx) => tx.user.findFirstOrThrow({ where: { tenantId: otherTenantId } }))).id;
    for (const [who, role] of [["manager", "MANAGER"], ["waiter", "WAITER"], ["waiter2", "WAITER"], ["kitchen", "KITCHEN"], ["admin2", "ADMIN"], ["admin3", "ADMIN"]] as const) await addStaff(who, role);

    // Données du serveur « waiter » et de « waiter2 » (qui ne doivent jamais se mélanger).
    for (const who of ["waiter", "waiter2"]) {
      const p = await api().put(`${S}/profiles/${ids[who]}`).set(as("manager")).send({
        position: "Serveur", contractType: "CDI", hiredAt: "2026-01-05", emergencyContact: `Contact-${who}`, notes: `NOTE-INTERNE-${who}`, hourlyRate: undefined,
      });
      expect(p.status).toBe(200);
      expect((await api().put(`${S}/profiles/${ids[who]}/kiosk-code`).set(as("manager")).send({ code: "2580" })).status).toBe(200);
      const profile = await raw((tx) => tx.staffProfile.findFirstOrThrow({ where: { userId: ids[who] } }));
      ids[`profile_${who}`] = profile.id;
      await raw(async (tx) => {
        await tx.shift.create({ data: { tenantId, staffId: profile.id, startsAt: new Date("2026-11-02T08:00:00Z"), endsAt: new Date("2026-11-02T16:00:00Z"), publishedAt: new Date(), notes: `shift-${who}` } });
        await tx.shift.create({ data: { tenantId, staffId: profile.id, startsAt: new Date("2026-11-03T08:00:00Z"), endsAt: new Date("2026-11-03T16:00:00Z"), notes: "brouillon" } });
        await tx.attendance.create({ data: { tenantId, staffId: profile.id, clockIn: new Date("2026-11-02T08:01:00Z"), clockOut: new Date("2026-11-02T16:00:00Z"), breakMinutes: 30, note: `pointage-${who}` } });
        await tx.absence.create({ data: { tenantId, staffId: profile.id, type: "SICK", from: new Date("2026-11-10T00:00:00Z"), to: new Date("2026-11-12T00:00:00Z"), reason: `motif-medical-${who}`, decisionNote: `decision-${who}` } });
        await tx.pushSubscription.create({ data: { tenantId, userId: ids[who], endpoint: `https://push.test/${who}`, p256dh: "k", auth: "a" } });
      });
    }
    // Messagerie : un message dans « Tous », un message direct entre les deux serveurs.
    const channels = (await api().get(`${V}/tenant/messaging/channels`).set(as("waiter"))).body as { id: string; kind: string }[];
    const all = channels.find((c) => c.kind === "ALL")!;
    expect((await api().post(`${V}/tenant/messaging/channels/${all.id}/messages`).set(as("waiter")).send({ body: "Bonjour à tous (waiter)" })).status).toBe(201);
    expect((await api().post(`${V}/tenant/messaging/channels/${all.id}/messages`).set(as("waiter2")).send({ body: "Message de waiter2" })).status).toBe(201);
    const dm = await api().post(`${V}/tenant/messaging/direct`).set(as("waiter")).send({ userId: ids.waiter2 });
    expect((await api().post(`${V}/tenant/messaging/channels/${dm.body.id}/messages`).set(as("waiter")).send({ body: "Secret direct de waiter" })).status).toBe(201);
    // Comptabilité rattachée à « waiter » : une commande encaissée.
    await raw(async (tx) => {
      const o = await tx.order.create({ data: { tenantId, number: 1, type: "DINE_IN", status: "DELIVERED", waiterId: ids.waiter, total: 5000, subtotal: 5000, paidAmount: 5000, paymentStatus: "PAID", closedAt: new Date() } });
      await tx.payment.create({ data: { tenantId, orderId: o.id, method: "CASH", status: "PAID", amount: 5000, recordedById: ids.waiter, paidAt: new Date() } });
    });
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  describe("export", () => {
    it("chacun exporte ses propres données ; seul l'administrateur exporte celles d'un autre", async () => {
      for (const who of ["admin", "manager", "waiter", "kitchen"]) expect((await api().get(`${S}/me/data-export`).set(as(who))).status).toBe(200);
      expect((await api().get(`${S}/me/data-export`)).status).toBe(401);
      for (const who of ["manager", "waiter", "kitchen"]) expect([who, (await api().get(`${S}/${ids.waiter}/data-export`).set(as(who))).status]).toEqual([who, 403]);
      expect((await api().get(`${S}/${ids.waiter}/data-export`).set(as("admin"))).status).toBe(200);
      expect((await api().get(`${S}/not-a-uuid/data-export`).set(as("admin"))).status).toBe(400);
    });

    it("isolation : un autre restaurant reçoit 404", async () => {
      expect((await api().get(`${S}/${ids.waiter}/data-export`).set(as("other"))).status).toBe(404);
      expect((await api().get(`${S}/${ids.otherAdmin}/data-export`).set(as("admin"))).status).toBe(404);
    });

    it("contient les données de la personne, sans secret, sans note interne, sans donnée d'autrui", async () => {
      const res = await api().get(`${S}/me/data-export`).set(as("waiter"));
      const body = res.body;
      expect(body.profile).toMatchObject({ id: ids.waiter, email: "waiter@brasserie.tg", firstName: "waiter", role: "WAITER" });
      expect(body.staffFile).toMatchObject({ position: "Serveur", contractType: "CDI", emergencyContact: "Contact-waiter", kioskCodeSet: true });
      expect(body.shifts).toHaveLength(1); // le brouillon n'est pas communiqué
      expect(body.attendances).toEqual([expect.objectContaining({ note: "pointage-waiter", breakMinutes: 30 })]);
      expect(body.absences).toEqual([expect.objectContaining({ type: "SICK", reason: "motif-medical-waiter" })]);
      expect(body.messages.map((m: { body: string }) => m.body).sort()).toEqual(["Bonjour à tous (waiter)", "Secret direct de waiter"]);
      expect(body.sessions.length).toBeGreaterThan(0);
      expect(body.loginEvents.length).toBeGreaterThan(0);
      const text = JSON.stringify(body);
      const u = await raw((tx) => tx.user.findUniqueOrThrow({ where: { id: ids.waiter }, include: { staffProfile: true } }));
      const rt = await raw((tx) => tx.refreshToken.findMany({ where: { userId: ids.waiter } }));
      for (const secret of [u.passwordHash, u.staffProfile!.kioskPinHash!, ...rt.map((r) => r.tokenHash), tok.waiter]) expect(text).not.toContain(secret);
      for (const key of ["passwordHash", "twoFactorSecret", "recoveryCodeHashes", "tokenHash", "kioskPinHash", "p256dh"]) expect(text).not.toContain(key);
      for (const other of ["NOTE-INTERNE", "waiter2", "Message de waiter2", "shift-waiter", "brouillon", "decision-waiter"]) expect([other, text.includes(other)]).toEqual([other, false]);
      const audit = await raw((tx) => tx.auditLog.findMany({ where: { tenantId, action: "staff.data_export", entityId: ids.waiter } }));
      expect(audit.length).toBeGreaterThan(0);
    });
  });

  describe("anonymisation", () => {
    const anonymize = (who: string, target: string, confirmName: string) => api().post(`${S}/${ids[target]}/anonymize`).set(as(who)).send({ confirmName });

    it("réservée à l'administrateur, jamais sur soi-même, avec saisie exacte du nom", async () => {
      for (const who of ["manager", "waiter", "kitchen"]) expect([who, (await anonymize(who, "waiter", "waiter Test")).status]).toEqual([who, 403]);
      expect((await api().post(`${S}/${ids.waiter}/anonymize`).send({ confirmName: "waiter Test" })).status).toBe(401);
      expect((await anonymize("admin", "admin", "Ama Koffi")).status).toBe(409);
      expect((await anonymize("admin", "waiter", "quelqu'un d'autre")).status).toBe(400);
      expect((await api().post(`${S}/${ids.waiter}/anonymize`).set(as("admin")).send({})).status).toBe(400);
      expect((await api().post(`${S}/${ids.waiter}/anonymize`).set(as("other")).send({ confirmName: "waiter Test" })).status).toBe(404);
      const still = await raw((tx) => tx.user.findUniqueOrThrow({ where: { id: ids.waiter } }));
      expect(still.anonymizedAt).toBeNull();
      expect(still.isActive).toBe(true);
    });

    it("efface les données personnelles et conserve la comptabilité", async () => {
      const before = await raw((tx) => tx.user.findUniqueOrThrow({ where: { id: ids.waiter } }));
      await raw((tx) => tx.loginEvent.updateMany({ where: { userId: ids.waiter }, data: { ip: "10.1.2.3", userAgent: "Firefox" } }));
      const res = await anonymize("admin", "waiter", " WAITER   test ");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ anonymized: true, alreadyDone: false });

      const u = await raw((tx) => tx.user.findUniqueOrThrow({ where: { id: ids.waiter }, include: { staffProfile: true } }));
      expect(u).toMatchObject({ isActive: false, phone: null, avatarUrl: null, twoFactorEnabled: false, twoFactorSecret: null, role: "WAITER", firstName: "Ancien membre" });
      expect(u.anonymizedAt).toBeInstanceOf(Date);
      expect(u.lastName).toMatch(/^n°/);
      expect(u.email).toMatch(/@anonyme\.invalid$/);
      expect(u.passwordHash).not.toBe(before.passwordHash);
      expect(u.staffProfile).toMatchObject({ emergencyContact: null, notes: null, kioskPinHash: null, position: "Serveur", contractType: "CDI" });
      expect(await raw((tx) => tx.refreshToken.count({ where: { userId: ids.waiter } }))).toBe(0);
      expect(await raw((tx) => tx.pushSubscription.count({ where: { userId: ids.waiter } }))).toBe(0);
      expect(await raw((tx) => tx.channelMember.count({ where: { userId: ids.waiter } }))).toBe(0);
      const events = await raw((tx) => tx.loginEvent.findMany({ where: { userId: ids.waiter } }));
      expect(events.length).toBeGreaterThan(0);
      for (const e of events) expect(e).toMatchObject({ ip: null, userAgent: null, email: expect.stringMatching(/@anonyme\.invalid$/) });
      const shifts = await raw((tx) => tx.shift.findMany({ where: { staffId: ids.profile_waiter } }));
      expect(shifts.every((s) => s.notes === null)).toBe(true);
      const absence = await raw((tx) => tx.absence.findFirstOrThrow({ where: { staffId: ids.profile_waiter } }));
      expect(absence).toMatchObject({ reason: null, decisionNote: null, type: "SICK" });
      const dm = await raw((tx) => tx.message.findMany({ where: { senderId: ids.waiter, channel: { isDirect: true } } }));
      expect(dm.map((m) => m.body)).toEqual(["[message supprimé]"]);
      // Conservé : commandes, paiements, pointages, journal d'audit.
      const order = await raw((tx) => tx.order.findFirstOrThrow({ where: { tenantId, waiterId: ids.waiter }, include: { payments: true } }));
      expect(order.total).toBe(5000);
      expect(order.payments).toEqual([expect.objectContaining({ amount: 5000, recordedById: ids.waiter })]);
      expect(await raw((tx) => tx.attendance.count({ where: { staffId: ids.profile_waiter } }))).toBe(1);
      const audit = await raw((tx) => tx.auditLog.findMany({ where: { tenantId, action: "staff.anonymized", entityId: ids.waiter } }));
      expect(audit).toHaveLength(1);
      expect(audit[0].userId).toBe(ids.admin);
      expect(JSON.stringify(audit[0].metadata)).not.toContain("waiter");
      // Un message de canal commun reste, sous l'identité anonyme.
      expect(await raw((tx) => tx.message.count({ where: { senderId: ids.waiter, body: "Bonjour à tous (waiter)" } }))).toBe(1);
      // La personne ne peut plus se connecter ni utiliser son ancien jeton.
      expect((await tenantLogin("brasserie", "waiter@brasserie.tg")).status).toBe(401);
      expect((await api().get(`${S}/me/data-export`).set(as("waiter"))).status).toBe(401);
      // La liste d'équipe l'indique ; l'autre serveur n'est pas touché.
      const list = (await api().get(S).set(as("admin"))).body as { id: string; anonymizedAt: string | null; firstName: string }[];
      expect(list.find((m) => m.id === ids.waiter)).toMatchObject({ firstName: "Ancien membre", anonymizedAt: expect.any(String) });
      const w2 = await raw((tx) => tx.user.findUniqueOrThrow({ where: { id: ids.waiter2 }, include: { staffProfile: true } }));
      expect(w2).toMatchObject({ anonymizedAt: null, isActive: true, firstName: "waiter2" });
      expect(w2.staffProfile!.notes).toBe("NOTE-INTERNE-waiter2");
      expect(await raw((tx) => tx.pushSubscription.count({ where: { userId: ids.waiter2 } }))).toBe(1);
    });

    it("supprime l'avatar du stockage", async () => {
      const storage = app.get(StorageService);
      const url = await storage.save(`tenants/${tenantId}/avatars`, "avatar", Buffer.from("png-factice"), "png");
      const key = url.split("/uploads/")[1];
      await raw((tx) => tx.user.update({ where: { id: ids.kitchen }, data: { avatarUrl: url } }));
      expect(await storage.read(key)).not.toBeNull();
      expect((await anonymize("admin", "kitchen", "kitchen Test")).status).toBe(200);
      expect(await storage.read(key)).toBeNull();
      expect((await raw((tx) => tx.user.findUniqueOrThrow({ where: { id: ids.kitchen } }))).avatarUrl).toBeNull();
    });

    it("est idempotente : un second appel ne change rien et n'écrit pas un second audit", async () => {
      const again = await api().post(`${S}/${ids.waiter}/anonymize`).set(as("admin")).send({ confirmName: "nom quelconque" });
      expect(again.status).toBe(200);
      expect(again.body).toEqual({ anonymized: true, alreadyDone: true });
      expect(await raw((tx) => tx.auditLog.count({ where: { tenantId, action: "staff.anonymized", entityId: ids.waiter } }))).toBe(1);
    });

    it("un compte anonymisé ne peut être ni réactivé, ni modifié, ni recevoir un mot de passe", async () => {
      expect((await api().patch(`${V}/tenant/security/users/${ids.waiter}/active`).set(as("admin")).send({ isActive: true })).status).toBe(409);
      expect((await api().post(`${V}/tenant/security/users/${ids.waiter}/reset-password`).set(as("admin")).send({})).status).toBe(409);
      expect((await api().patch(`${S}/${ids.waiter}`).set(as("admin")).send({ firstName: "Retour" })).status).toBe(409);
      const u = await raw((tx) => tx.user.findUniqueOrThrow({ where: { id: ids.waiter } }));
      expect(u.isActive).toBe(false);
    });

    it("protège le dernier administrateur, même avec deux requêtes simultanées", async () => {
      // Il reste admin, admin2, admin3 : on en anonymise un seul (admin3), puis deux administrateurs s'anonymisent mutuellement.
      expect((await anonymize("admin", "admin3", "admin3 Test")).status).toBe(200);
      const [a, b] = await Promise.all([anonymize("admin", "admin2", "admin2 Test"), anonymize("admin2", "admin", "Ama Koffi")]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const active = await raw((tx) => tx.user.count({ where: { tenantId, role: "ADMIN", isActive: true } }));
      expect(active).toBe(1);
    });
  });
});
