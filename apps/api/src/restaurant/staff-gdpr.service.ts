import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import * as argon2 from "argon2";
import { randomBytes } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { StorageService } from "../storage/storage.service";
import { dateToDay, fullName } from "../staff/staff.common";

const norm = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("fr");

/** Libellé neutre des comptes anonymisés (« Ancien membre n°a1b2c3 »). */
export const anonymousStaffName = (id: string) => ({ firstName: "Ancien membre", lastName: `n°${id.slice(0, 6)}` });

/**
 * RGPD du personnel : export des données d'une personne (accès / portabilité) et anonymisation (effacement).
 * Ce que la loi ou la comptabilité impose de garder (commandes, paiements, pointages, paie, journal d'audit) reste rattaché
 * à l'identifiant, qui ne désigne plus personne. Registre de conservation : `docs/API.md` (X7).
 */
@Injectable()
export class StaffGdprService {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  /** Données de la personne en JSON : jamais de secret (mot de passe, 2FA, jetons, code de pointage) ni de note interne du responsable. */
  async export(tenantId: string, userId: string, actorId: string) {
    return this.prisma.asTenant(tenantId, async (tx) => {
      const u = await tx.user.findFirst({ where: { id: userId, tenantId, role: { not: "CUSTOMER" } }, include: { staffProfile: true } });
      if (!u) throw new NotFoundException("Membre introuvable");
      const staffId = u.staffProfile?.id;
      const [shifts, attendances, absences, messages, sessions, loginEvents] = await Promise.all([
        staffId ? tx.shift.findMany({ where: { tenantId, staffId, publishedAt: { not: null } }, orderBy: { startsAt: "asc" }, select: { startsAt: true, endsAt: true, position: true } }) : [],
        staffId ? tx.attendance.findMany({ where: { tenantId, staffId }, orderBy: { clockIn: "asc" }, select: { clockIn: true, clockOut: true, breakMinutes: true, source: true, note: true } }) : [],
        staffId ? tx.absence.findMany({ where: { tenantId, staffId }, orderBy: { from: "asc" }, select: { type: true, from: true, to: true, status: true, reason: true, createdAt: true } }) : [],
        tx.message.findMany({ where: { tenantId, senderId: userId }, orderBy: { createdAt: "asc" }, select: { body: true, createdAt: true, channel: { select: { name: true, isDirect: true } } } }),
        tx.refreshToken.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, select: { userAgent: true, ip: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true } }),
        tx.loginEvent.findMany({ where: { tenantId, userId }, orderBy: { createdAt: "desc" }, take: 1000, select: { result: true, ip: true, userAgent: true, createdAt: true } }),
      ]);
      const p = u.staffProfile;
      await tx.auditLog.create({ data: { tenantId, userId: actorId, action: "staff.data_export", entity: "User", entityId: userId, metadata: { self: actorId === userId } } });
      return {
        exportedAt: new Date(),
        profile: {
          id: u.id, email: u.email, firstName: u.firstName, lastName: u.lastName, phone: u.phone, role: u.role, locale: u.locale, isActive: u.isActive,
          twoFactorEnabled: u.twoFactorEnabled, avatarUrl: u.avatarUrl, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt, lastLoginIp: u.lastLoginIp, consentAt: u.consentAt,
        },
        staffFile: p && {
          position: p.position, contractType: p.contractType, hiredAt: dateToDay(p.hiredAt), contractEndsAt: p.contractEndsAt ? dateToDay(p.contractEndsAt) : null,
          emergencyContact: p.emergencyContact, hourlyRate: p.hourlyRate, overtimeMultiplier: Number(p.overtimeMultiplier), kioskCodeSet: !!p.kioskPinHash,
        },
        shifts, attendances, absences,
        messages: messages.map((m) => ({ channel: m.channel.isDirect ? "Message direct" : m.channel.name, body: m.body, createdAt: m.createdAt })),
        sessions, loginEvents,
      };
    });
  }

  /**
   * Anonymise un membre (ADMIN uniquement, pas soi-même, pas le dernier administrateur actif). Une seule transaction ; idempotent :
   * un compte déjà anonymisé renvoie `{ anonymized: true, alreadyDone: true }` sans rien changer (ni audit).
   */
  async anonymize(tenantId: string, userId: string, actorId: string, confirmName: string) {
    const randomPassword = await argon2.hash(randomBytes(24).toString("base64url"));
    const avatar = await this.prisma.asTenant(tenantId, async (tx) => {
      // Sérialise les anonymisations d'un restaurant : « dernier administrateur » reste vrai même avec deux requêtes simultanées.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"staff-anonymize:" + tenantId}))`;
      const u = await tx.user.findFirst({ where: { id: userId, tenantId, role: { not: "CUSTOMER" } }, include: { staffProfile: { select: { id: true } } } });
      if (!u) throw new NotFoundException("Membre introuvable");
      if (u.anonymizedAt) return "done" as const;
      if (u.id === actorId) throw new ConflictException("Vous ne pouvez pas anonymiser votre propre compte");
      if (norm(confirmName) !== norm(fullName(u))) throw new BadRequestException("Le nom saisi ne correspond pas à celui du membre");
      if (u.role === "ADMIN" && u.isActive) {
        const others = await tx.user.count({ where: { tenantId, role: "ADMIN", isActive: true, anonymizedAt: null, id: { not: u.id } } });
        if (others === 0) throw new ConflictException("Impossible : c'est le dernier administrateur actif du restaurant");
      }
      const phone = u.phone?.trim();
      const to = [u.email, ...(phone ? [phone] : [])];
      const anon = anonymousStaffName(u.id);
      const sessions = await tx.refreshToken.deleteMany({ where: { userId: u.id } });
      const push = await tx.pushSubscription.deleteMany({ where: { userId: u.id } });
      await tx.passwordReset.deleteMany({ where: { userId: u.id } });
      await tx.emailVerification.deleteMany({ where: { userId: u.id } });
      await tx.channelMember.deleteMany({ where: { tenantId, userId: u.id } });
      // Messages directs : le contenu est effacé ; ceux des canaux communs restent (historique de service) sous le nom anonyme.
      await tx.message.updateMany({ where: { tenantId, senderId: u.id, channel: { isDirect: true } }, data: { body: "[message supprimé]", mentions: [] } });
      await tx.loginEvent.updateMany({ where: { userId: u.id }, data: { email: `anonyme-${u.id}@anonyme.invalid`, ip: null, userAgent: null } });
      await tx.notificationLog.updateMany({ where: { tenantId, to: { in: to } }, data: { to: "[supprimé]", subject: null, data: Prisma.DbNull } });
      if (u.staffProfile) {
        await tx.staffProfile.update({ where: { id: u.staffProfile.id }, data: { emergencyContact: null, notes: null, kioskPinHash: null, kioskFailedCount: 0, kioskLockedUntil: null } });
        await tx.shift.updateMany({ where: { tenantId, staffId: u.staffProfile.id }, data: { notes: null } });
        await tx.absence.updateMany({ where: { tenantId, staffId: u.staffProfile.id }, data: { reason: null, decisionNote: null } });
      }
      await tx.user.update({
        where: { id: u.id },
        data: {
          ...anon, email: `ancien-membre-${u.id}@anonyme.invalid`, phone: null, avatarUrl: null, passwordHash: randomPassword, isActive: false, anonymizedAt: new Date(),
          consentAt: null, emailVerifiedAt: null, notificationPrefs: Prisma.DbNull, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, lastLoginIp: null,
          twoFactorEnabled: false, twoFactorSecret: null, recoveryCodeHashes: [],
        },
      });
      await tx.auditLog.create({ data: { tenantId, userId: actorId, action: "staff.anonymized", entity: "User", entityId: u.id, metadata: { role: u.role, sessionsDeleted: sessions.count, pushDeleted: push.count } } });
      return u.avatarUrl ?? null;
    });
    // Après validation de la transaction : un échec de stockage ne doit pas annuler l'anonymisation (le fichier est alors orphelin).
    if (avatar && avatar !== "done") await this.storage.remove(avatar).catch(() => undefined);
    return { anonymized: true, alreadyDone: avatar === "done" };
  }
}
