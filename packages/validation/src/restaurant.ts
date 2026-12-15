import { z } from "zod";
import { normalizePhone } from "@restaurant/utils";
import { orderDeliveryInputSchema } from "./delivery";

/** Schémas de la phase 1 : équipe, tables, menu, commandes, encaissement, caisse. */

const uuid = z.string().uuid();
const money = z.number().int().min(0).max(100_000_000);
const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure invalide (HH:MM)");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date invalide (AAAA-MM-JJ)");
const optHm = z.union([hm, z.literal("").transform(() => null), z.null()]).optional();
const optDay = z.union([day, z.literal("").transform(() => null), z.null()]).optional();
const optText = (max: number) => z.string().trim().max(max).optional().or(z.literal("").transform(() => undefined));

// ── Équipe du restaurant ──
export const staffRoleSchema = z.enum(["ADMIN", "MANAGER", "WAITER", "KITCHEN", "DRIVER"]);
export const createStaffSchema = z.object({
  email: z.string().trim().email(),
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  phone: optText(25),
  role: staffRoleSchema,
});
export const updateStaffSchema = z.object({
  firstName: z.string().trim().min(1).max(60).optional(),
  lastName: z.string().trim().min(1).max(60).optional(),
  phone: optText(25),
  role: staffRoleSchema.optional(),
});

/** Effacement RGPD d'un membre : l'administrateur saisit le nom complet affiché pour confirmer. */
export const anonymizeStaffSchema = z.object({ confirmName: z.string().trim().min(1).max(130) });
export type AnonymizeStaffInput = z.infer<typeof anonymizeStaffSchema>;

// ── Tables ──
export const tableStatusSchema = z.enum(["FREE", "RESERVED", "OCCUPIED", "CLEANING"]);
export const tableInputSchema = z.object({
  label: z.string().trim().min(1).max(20),
  capacity: z.number().int().min(1).max(50),
  isActive: z.boolean().default(true),
});
export const tableUpdateSchema = tableInputSchema.partial().extend({ status: tableStatusSchema.optional() });

// ── Menu ──
export const categoryInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: optText(200),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  isActive: z.boolean().default(true),
});
export const categoryUpdateSchema = categoryInputSchema.partial();
export const reorderSchema = z.object({ ids: z.array(uuid).min(1).max(500) });

export const optionGroupInputSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    minChoices: z.number().int().min(0).max(20).default(0),
    maxChoices: z.number().int().min(1).max(20).default(1),
    options: z.array(z.object({ name: z.string().trim().min(1).max(60), extra: money.default(0) })).min(1).max(30),
  })
  .refine((g) => g.minChoices <= g.maxChoices, { message: "Le minimum dépasse le maximum", path: ["minChoices"] })
  .refine((g) => g.minChoices <= g.options.length, { message: "Pas assez d'options pour le minimum demandé", path: ["minChoices"] });

export const menuItemInputSchema = z.object({
  categoryId: uuid,
  name: z.string().trim().min(1).max(80),
  description: optText(400),
  price: money,
  /** Taux de TVA en % ; par défaut celui du restaurant (paramètres « exploitation »). */
  vatRate: z.number().min(0).max(30).optional(),
  prepMinutes: z.number().int().min(0).max(240).default(10),
  isAvailable: z.boolean().default(true),
  /** Plage horaire de service (fuseau du restaurant) ; vide = toute la journée. */
  availableFrom: optHm,
  availableTo: optHm,
  isDishOfDay: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  allergenCodes: z.array(z.string().min(2).max(20)).max(14).default([]),
  /** Les groupes d'options sont remplacés en bloc à chaque enregistrement. */
  optionGroups: z.array(optionGroupInputSchema).max(10).default([]),
});
const bothHours = (o: { availableFrom?: string | null; availableTo?: string | null }) => !o.availableFrom === !o.availableTo;
const hoursMsg = { message: "Renseignez les deux heures (de / à) ou aucune", path: ["availableTo"] };
export const menuItemUpdateSchema = menuItemInputSchema.partial();
export const availabilitySchema = z.object({ isAvailable: z.boolean() });

// ── Formules ──
export const formulaStepInputSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    minChoices: z.number().int().min(0).max(10).default(1),
    maxChoices: z.number().int().min(1).max(10).default(1),
    menuItemIds: z.array(uuid).min(1, "Proposez au moins un plat").max(40),
  })
  .refine((st) => st.minChoices <= st.maxChoices, { message: "Le minimum dépasse le maximum", path: ["minChoices"] });
export const formulaInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: optText(300),
    price: money,
    isActive: z.boolean().default(true),
    availableFrom: optHm,
    availableTo: optHm,
    sortOrder: z.number().int().min(0).max(10_000).default(0),
    /** Les étapes sont remplacées en bloc à chaque enregistrement. */
    steps: z.array(formulaStepInputSchema).min(1, "Ajoutez au moins une étape").max(8),
  })
  .refine(bothHours, hoursMsg);
export const formulaUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: optText(300),
  price: money.optional(),
  isActive: z.boolean().optional(),
  availableFrom: optHm,
  availableTo: optHm,
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  steps: z.array(formulaStepInputSchema).min(1, "Ajoutez au moins une étape").max(8).optional(),
});

// ── Promotions ──
export const promotionKindSchema = z.enum(["PERCENT", "AMOUNT"]);
export const promotionInputSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    kind: promotionKindSchema,
    /** % (1–100) ou FCFA retirés par unité. */
    value: z.number().int().min(1).max(100_000_000),
    menuItemId: uuid.optional().nullable(),
    categoryId: uuid.optional().nullable(),
    startsOn: optDay,
    endsOn: optDay,
    /** Jours ISO 1 (lundi) – 7 (dimanche) ; vide = tous les jours. */
    days: z.array(z.number().int().min(1).max(7)).max(7).default([]),
    fromTime: optHm,
    toTime: optHm,
    isActive: z.boolean().default(true),
  })
  .refine((p) => !!p.menuItemId !== !!p.categoryId, { message: "Choisissez un plat ou une catégorie", path: ["menuItemId"] })
  .refine((p) => p.kind !== "PERCENT" || p.value <= 100, { message: "Une remise en pourcentage ne dépasse pas 100", path: ["value"] })
  .refine((p) => !p.startsOn || !p.endsOn || p.startsOn <= p.endsOn, { message: "La fin précède le début", path: ["endsOn"] })
  .refine((p) => !p.fromTime === !p.toTime, { message: "Renseignez les deux heures (de / à) ou aucune", path: ["toTime"] });
export const promotionActiveSchema = z.object({ isActive: z.boolean() });

// ── Commandes ──
export const orderTypeSchema = z.enum(["DINE_IN", "TAKEAWAY", "DELIVERY"]);
export const orderItemInputSchema = z
  .object({
    /** Un plat… */
    menuItemId: uuid.optional(),
    /** …ou une formule (avec un choix de plat par étape). */
    formulaId: uuid.optional(),
    choices: z.array(z.object({ stepId: uuid, menuItemId: uuid })).max(30).default([]),
    quantity: z.number().int().min(1).max(99),
    optionIds: z.array(uuid).max(30).default([]),
    instructions: optText(200),
    course: z.number().int().min(1).max(5).default(1),
  })
  .refine((i) => !!i.menuItemId !== !!i.formulaId, { message: "Indiquez un plat ou une formule", path: ["menuItemId"] });
export const createOrderSchema = z
  .object({
    type: orderTypeSchema,
    tableId: uuid.optional(),
    /** P2A : commande ouverte depuis une réservation installée (la table doit être l'une des siennes). */
    reservationId: uuid.optional(),
    customerName: optText(60),
    /** À emporter : téléphone pour le SMS « commande prête ». */
    customerPhone: z.string().trim().max(25).refine((v) => v === "" || !!normalizePhone(v), "Numéro de téléphone invalide").optional().transform((v) => (v ? v : undefined)),
    notes: optText(300),
    /** X2 : livraison (type DELIVERY) — zone, quartier, adresse et repère. Le nom et le téléphone du client sont obligatoires. */
    delivery: orderDeliveryInputSchema.optional(),
    items: z.array(orderItemInputSchema).min(1).max(100),
  })
  .refine((o) => o.type !== "DINE_IN" || !!o.tableId, { message: "Choisissez une table", path: ["tableId"] })
  .refine((o) => o.type !== "DELIVERY" || !!o.delivery, { message: "Renseignez l'adresse de livraison", path: ["delivery"] })
  .refine((o) => o.type !== "DELIVERY" || !!o.customerName, { message: "Indiquez le nom du client", path: ["customerName"] })
  .refine((o) => o.type !== "DELIVERY" || !!o.customerPhone, { message: "Indiquez le téléphone du client", path: ["customerPhone"] });
export const addItemsSchema = z.object({ items: z.array(orderItemInputSchema).min(1).max(100) });
export const updateOrderItemSchema = z.object({
  quantity: z.number().int().min(1).max(99).optional(),
  /** Chaîne vide = effacer les consignes ; absent = inchangé. */
  instructions: z.string().trim().max(200).optional(),
});
export const itemStatusSchema = z.object({ status: z.enum(["PENDING", "IN_PROGRESS", "READY", "SERVED"]) });
export const reasonSchema = z.object({ reason: z.string().trim().min(3).max(200) });
export const listOrdersQuerySchema = z.object({
  status: z.enum(["PENDING", "IN_PROGRESS", "READY", "DELIVERED", "CANCELLED"]).optional(),
  paymentStatus: z.enum(["UNPAID", "PARTIAL", "PAID"]).optional(),
  type: orderTypeSchema.optional(),
  tableId: uuid.optional(),
  /** Commandes non clôturées (en cours de service). */
  open: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  /** Jour (AAAA-MM-JJ) dans le fuseau du restaurant. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
});

// ── Encaissement ──
export const orderPaymentMethodSchema = z.enum(["CASH", "CARD", "FLOOZ", "TMONEY", "OTHER"]);
export const orderPaymentSchema = z
  .object({
    method: orderPaymentMethodSchema,
    /** Montant affecté à l'addition (hors pourboire). */
    amount: z.number().int().min(1).max(100_000_000),
    tip: money.default(0),
    /** Espèces : somme remise par le client (pour calculer la monnaie). */
    tendered: money.optional(),
    reference: optText(80),
    /** Partage par article : quantités payées par ligne. */
    allocations: z.array(z.object({ orderItemId: uuid, quantity: z.number().int().min(1).max(99) })).max(100).optional(),
  })
  .refine((p) => !["FLOOZ", "TMONEY"].includes(p.method) || !!p.reference, {
    message: "La référence de transaction est obligatoire", path: ["reference"],
  })
  .refine((p) => p.method !== "CASH" || p.tendered === undefined || p.tendered >= p.amount + p.tip, {
    message: "La somme remise est inférieure au montant", path: ["tendered"],
  });

// ── Caisse ──
export const openRegisterSchema = z.object({ opening: money });
export const closeRegisterSchema = z.object({ counted: money, notes: optText(300) });

export type CreateStaffInput = z.infer<typeof createStaffSchema>;
export type TableInput = z.infer<typeof tableInputSchema>;
export type CategoryInput = z.infer<typeof categoryInputSchema>;
export type MenuItemInput = z.infer<typeof menuItemInputSchema>;
export type FormulaInput = z.infer<typeof formulaInputSchema>;
export type FormulaUpdateInput = z.infer<typeof formulaUpdateSchema>;
export type PromotionInput = z.infer<typeof promotionInputSchema>;
export type OrderItemInput = z.infer<typeof orderItemInputSchema>;
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type OrderPaymentInput = z.infer<typeof orderPaymentSchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
