/**
 * Estado de cuenta para compartir por WhatsApp (semanas de LUNES a SÁBADO).
 *
 * Cada semana se muestra con:
 *   • sus pedidos (los pagados ese mismo día salen como "-> *PAGADO*" y no cuentan como deuda)
 *   • Deuda Semana  = suma de los pedidos que quedaron a cuenta
 *   • Abono         = lo que el cliente abonó y se restó en esa semana
 *   • Subtotal      = Deuda Semana − Abono
 *
 * Cómo se reparten los pagos:
 *   1. Pago de un pedido/día (id `pay-sem-<idPedido>-<n>`) o abono transferido de cuenta
 *      diaria: deja ese pedido como PAGADO (no aparece como abono).
 *   2. Cualquier otro pago se resta primero en la semana en que se hizo.
 *   3. Lo que sobra va a la semana pendiente más antigua (y así sucesivamente).
 *      Lo que aún sobre es saldo a favor.
 *
 * Modo NORMAL: se detallan "Semana pasada" + "Esta semana" (sábado/domingo) o
 * "Semana antepasada" + "Semana pasada" + "Esta semana" (lunes a viernes);
 * lo anterior se junta en "Cuenta pasada".
 * Modo PERSONALIZADO: se detallan las semanas pendientes que se elijan, sin recortar.
 */
import type { ConsumptionRecord, PaymentRecord } from '../types';

export interface StatementInput {
  clientName: string;
  consumptions: ConsumptionRecord[]; // del cliente
  payments: PaymentRecord[]; // del cliente
  /** Fecha en que se comparte (YYYY-MM-DD). */
  today: string;
  /** Solo modo personalizado: lunes (YYYY-MM-DD) de las semanas a detallar. */
  selectedMondays?: string[];
}

const cents = (n: number) => Math.round((Number(n) || 0) * 100);
const money = (c: number) => `S/ ${(c / 100).toFixed(2)}`;
export const ddmm = (date: string) => date.split('-').slice(1).reverse().join('/');

export const addDays = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
/** 0 = domingo … 6 = sábado */
const weekday = (date: string): number => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};
/** Lunes de la semana de `date` (el domingo pertenece a la semana que termina ese sábado). */
export const mondayOf = (date: string): string => {
  const dow = weekday(date);
  return addDays(date, dow === 0 ? -6 : 1 - dow);
};

const describeConsumption = (c: ConsumptionRecord): string => {
  const lunches = c.lunches
    .map((l) => `${l.quantity}x ${l.menuType === 'menu_completo' ? 'Menú Completo' : 'Segundo Solo'}`)
    .join(', ');
  const extras = c.extras.map((e) => `${e.quantity}x ${e.name}`).join(', ');
  return [lunches, extras].filter(Boolean).join(' + ') || 'Consumo';
};

const byTime = <T extends { date: string; timestamp: string }>(a: T, b: T) =>
  a.date.localeCompare(b.date) || (a.timestamp || '').localeCompare(b.timestamp || '');

const LINK_RE = /^pay-sem-(.+)-\d+$/;
const TRANSFER_DATE_RE = /\((\d{4}-\d{2}-\d{2})\)/;

export interface WeekItem {
  consumption: ConsumptionRecord;
  paid: boolean; // pagado ese día (se muestra "PAGADO")
}
export interface WeekAbono {
  payment: PaymentRecord;
  amountCents: number; // lo que se restó en esta semana
}
export interface StatementWeek {
  monday: string;
  saturday: string;
  isCurrent: boolean;
  items: WeekItem[];
  deudaCents: number;
  abonos: WeekAbono[];
  abonoCents: number;
  subtotalCents: number;
}
export interface StatementWeeks {
  weeks: StatementWeek[]; // todas las semanas con pedidos, de la más antigua a la más nueva
  creditCents: number;
  saldoCents: number;
}

export function computeStatementWeeks(
  consumptions: ConsumptionRecord[],
  payments: PaymentRecord[],
  today: string
): StatementWeeks {
  const thisMonday = mondayOf(today);
  const cons = consumptions.filter((c) => c.date <= today && cents(c.total) > 0).sort(byTime);
  const pays = payments.filter((p) => p.date <= today && cents(p.amount) > 0).sort(byTime);

  const directlyPaid = (c: ConsumptionRecord) => c.paymentStatus === 'pagado' && c.paymentMethod !== 'abono';
  const rem = new Map<string, number>();
  const paidIds = new Set<string>();
  cons.forEach((c) => {
    if (directlyPaid(c)) paidIds.add(c.id);
    else rem.set(c.id, cents(c.total));
  });
  const debts = cons.filter((c) => !paidIds.has(c.id));

  // Abonos transferidos de cuenta diaria que corresponden a un pedido ya pagado
  const usedDirect = new Set<string>();
  const skipPayment = new Set<string>();
  pays.forEach((p) => {
    if (!p.id.startsWith('pay-trans-')) return;
    const m = (p.notes || '').match(TRANSFER_DATE_RE);
    if (!m) return;
    const match = cons.find(
      (c) => paidIds.has(c.id) && !usedDirect.has(c.id) && c.date === m[1] && cents(c.total) === cents(p.amount)
    );
    if (match) {
      usedDirect.add(match.id);
      skipPayment.add(p.id);
    }
  });

  const abonosByWeek = new Map<string, WeekAbono[]>();
  const addAbono = (monday: string, payment: PaymentRecord, amountCents: number) => {
    const list = abonosByWeek.get(monday) || [];
    const prev = list.find((a) => a.payment.id === payment.id);
    if (prev) prev.amountCents += amountCents;
    else list.push({ payment, amountCents });
    abonosByWeek.set(monday, list);
  };
  const apply = (payment: PaymentRecord, targets: ConsumptionRecord[], available: number): number => {
    let left = available;
    for (const c of targets) {
      if (left <= 0) break;
      const r = rem.get(c.id) || 0;
      if (r <= 0) continue;
      const used = Math.min(r, left);
      rem.set(c.id, r - used);
      left -= used;
      addAbono(mondayOf(c.date), payment, used);
    }
    return left;
  };

  // 1 y 2: pagos de un pedido → PAGADO; los demás, primero a su propia semana
  const overflow: { payment: PaymentRecord; left: number }[] = [];
  pays.forEach((p) => {
    if (skipPayment.has(p.id)) return;
    const link = p.id.match(LINK_RE);
    const linked = link ? debts.find((c) => c.id === link[1]) : undefined;
    if (linked) {
      const r = rem.get(linked.id) || 0;
      const used = Math.min(r, cents(p.amount));
      rem.set(linked.id, r - used);
      if (r - used === 0) paidIds.add(linked.id);
      else if (used > 0) addAbono(mondayOf(linked.date), p, used);
      const left = cents(p.amount) - used;
      if (left > 0) overflow.push({ payment: p, left });
      return;
    }
    const monday = mondayOf(p.date);
    const week = debts.filter((c) => mondayOf(c.date) === monday);
    const left = apply(p, week, cents(p.amount));
    if (left > 0) overflow.push({ payment: p, left });
  });

  // 3: lo que sobra, a la semana pendiente más antigua
  let creditCents = 0;
  overflow.forEach(({ payment, left }) => {
    creditCents += apply(payment, debts, left);
  });

  const weeksMap = new Map<string, StatementWeek>();
  cons.forEach((c) => {
    const monday = mondayOf(c.date);
    const w =
      weeksMap.get(monday) ||
      ({
        monday,
        saturday: addDays(monday, 5),
        isCurrent: monday === thisMonday,
        items: [],
        deudaCents: 0,
        abonos: [],
        abonoCents: 0,
        subtotalCents: 0,
      } as StatementWeek);
    const paid = paidIds.has(c.id);
    w.items.push({ consumption: c, paid });
    if (!paid) w.deudaCents += cents(c.total);
    weeksMap.set(monday, w);
  });
  const weeks = [...weeksMap.values()].sort((a, b) => a.monday.localeCompare(b.monday));
  weeks.forEach((w) => {
    w.abonos = (abonosByWeek.get(w.monday) || []).sort((a, b) => byTime(a.payment, b.payment));
    w.abonoCents = w.abonos.reduce((s, a) => s + a.amountCents, 0);
    w.subtotalCents = w.deudaCents - w.abonoCents;
  });
  const saldoCents = weeks.reduce((s, w) => s + w.subtotalCents, 0);
  return { weeks, creditCents, saldoCents };
}

const SEP = `--------------------------------\n`;

const renderWeek = (title: string, w: StatementWeek): string => {
  let s = `*${title}* (${ddmm(w.monday)} al ${ddmm(w.saturday)})\n`;
  w.items.forEach(({ consumption: c, paid }) => {
    const value = paid ? 'PAGADO' : money(cents(c.total));
    s += `• ${c.dayOfWeek} ${ddmm(c.date)}: ${describeConsumption(c)} -> *${value}*\n`;
  });
  s += SEP;
  s += `_Deuda Semana: ${money(w.deudaCents)}_\n`;
  if (w.abonos.length > 0) {
    s += `*ABONO:*\n`;
    w.abonos.forEach(({ payment: p, amountCents }) => {
      const partial = amountCents < cents(p.amount) ? ` (de un pago de ${money(cents(p.amount))})` : '';
      s += `✅ ${p.dayOfWeek} ${ddmm(p.date)}: ${money(amountCents)} (${p.method.toUpperCase()})${partial}\n`;
    });
    s += `_Total abonado: ${money(w.abonoCents)}_\n`;
    s += SEP;
  }
  s += `*Subtotal: ${money(w.subtotalCents)}*\n`;
  s += SEP;
  return s;
};

export interface StatementResult {
  message: string;
  saldoCents: number;
}

export function buildWeeklyStatement({
  clientName,
  consumptions,
  payments,
  today,
  selectedMondays,
}: StatementInput): StatementResult {
  const { weeks, creditCents, saldoCents } = computeStatementWeeks(consumptions, payments, today);
  const open = weeks.filter((w) => w.subtotalCents > 0);

  let msg = `*FUENTE DE SODA CRISS* 🍽️\n`;
  msg += `*ESTADO DE CUENTA - ${clientName.toUpperCase()}*\n`;
  msg += `📅 *Fecha:* ${ddmm(today)}/${today.slice(0, 4)}\n`;
  msg += SEP;

  if (saldoCents <= 0) {
    msg += `✅ *No tiene deuda pendiente.*\n`;
    if (creditCents > 0) msg += `💚 *Saldo a favor:* ${money(creditCents)}\n`;
    msg += `\n_¡Muchas gracias por su preferencia! Fuente de Soda Criss._`;
    return { message: msg, saldoCents: 0 };
  }

  const thisMonday = mondayOf(today);
  let detailed: { title: string; w: StatementWeek }[];
  let cuentaPasada = 0;

  if (selectedMondays) {
    // Personalizado: las semanas elegidas, completas
    const sel = new Set(selectedMondays);
    detailed = open
      .filter((w) => sel.has(w.monday))
      .map((w) => ({ title: w.isCurrent ? 'SEMANA ACTUAL' : 'SEMANA', w }));
    cuentaPasada = open.filter((w) => !sel.has(w.monday)).reduce((s, w) => s + w.subtotalCents, 0);
  } else {
    const dow = weekday(today);
    const weekClosed = dow === 6 || dow === 0;
    const titles = new Map<string, string>([[thisMonday, 'ESTA SEMANA'], [addDays(thisMonday, -7), 'SEMANA PASADA']]);
    if (!weekClosed) titles.set(addDays(thisMonday, -14), 'SEMANA ANTEPASADA');
    detailed = open.filter((w) => titles.has(w.monday)).map((w) => ({ title: titles.get(w.monday)!, w }));
    cuentaPasada = open.filter((w) => !titles.has(w.monday)).reduce((s, w) => s + w.subtotalCents, 0);
  }

  if (cuentaPasada > 0) {
    msg += `🗂️ *${selectedMondays ? 'OTRAS SEMANAS PENDIENTES' : 'CUENTA PASADA'}:* ${money(cuentaPasada)}\n`;
    msg += SEP;
  }
  detailed.forEach(({ title, w }) => {
    msg += renderWeek(title, w);
  });

  const total = cuentaPasada + detailed.reduce((s, d) => s + d.w.subtotalCents, 0);
  msg += `⚠️ *SALDO PENDIENTE: ${money(total)}*\n\n`;
  msg += `_¡Muchas gracias por su preferencia! Fuente de Soda Criss._`;
  return { message: msg, saldoCents: total };
}
