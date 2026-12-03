/**
 * Estado de cuenta para compartir por WhatsApp (semanas de LUNES a SÁBADO).
 *
 * Reglas:
 *  - Deuda = pedidos a cuenta. Los pagados al momento no son deuda.
 *  - Pago de un solo pedido/día (id `pay-sem-<idPedido>-<n>`, o el abono transferido de cuenta
 *    diaria que corresponde a un pedido ya pagado): ese pedido sale "-> *PAGADO*", no suma a la
 *    deuda y no aparece como abono.
 *  - Los demás pagos (abonos, "Cancelo DP", "Cancelo DA", saldos) se aplican del pedido MÁS
 *    ANTIGUO al más nuevo (igual que el cuaderno pinta de verde).
 *
 * Modo NORMAL: si se comparte en SÁBADO (o domingo) se detallan "Semana pasada" y "Esta semana";
 * de LUNES a VIERNES, "Semana antepasada", "Semana pasada" y "Esta semana". Solo se detallan las
 * semanas que aún deben; lo anterior se junta en "Cuenta pasada".
 * Modo PERSONALIZADO: se detallan las semanas elegidas (también las ya pagadas, marcadas
 * "✅ (Pagado)"); las pendientes no elegidas van juntas en "Otras semanas pendientes".
 * Una semana pagada a medias (un abono ya cubrió una parte) lleva en su título
 * "⚠️ (Falta pagar: S/ X)"; las que no tienen abono salen normal.
 * En ambos, los abonos van al final (solo la parte que se aplicó a semanas detalladas que aún deben).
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
  paid: boolean; // pagado solo (se muestra "PAGADO")
}
export interface StatementWeek {
  monday: string;
  saturday: string;
  isCurrent: boolean;
  items: WeekItem[];
  deudaCents: number; // suma de los pedidos a cuenta (sin los PAGADO)
  abonoCents: number; // lo que los abonos ya cubrieron de esta semana
  openCents: number; // lo que aún debe de esta semana
}
export interface AbonoApplied {
  payment: PaymentRecord;
  byMonday: Map<string, number>; // cuánto de este abono fue a cada semana
}
export interface StatementWeeks {
  weeks: StatementWeek[]; // semanas con pedidos, de la más antigua a la más nueva
  abonos: AbonoApplied[];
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

  const paidIds = new Set<string>();
  const rem = new Map<string, number>();
  cons.forEach((c) => {
    if (c.paymentStatus === 'pagado' && c.paymentMethod !== 'abono') paidIds.add(c.id);
    else rem.set(c.id, cents(c.total));
  });
  const debts = cons.filter((c) => !paidIds.has(c.id));

  // Abonos transferidos de cuenta diaria que corresponden a un pedido ya pagado: no son abonos
  const usedDirect = new Set<string>();
  const skip = new Set<string>();
  pays.forEach((p) => {
    if (!p.id.startsWith('pay-trans-')) return;
    const m = (p.notes || '').match(TRANSFER_DATE_RE);
    if (!m) return;
    const match = cons.find(
      (c) => paidIds.has(c.id) && !usedDirect.has(c.id) && c.date === m[1] && cents(c.total) === cents(p.amount)
    );
    if (match) {
      usedDirect.add(match.id);
      skip.add(p.id);
    }
  });

  const abonos: AbonoApplied[] = [];
  const getAbono = (p: PaymentRecord): AbonoApplied => {
    let a = abonos.find((x) => x.payment.id === p.id);
    if (!a) {
      a = { payment: p, byMonday: new Map() };
      abonos.push(a);
    }
    return a;
  };
  const apply = (p: PaymentRecord, targets: ConsumptionRecord[], available: number): number => {
    let left = available;
    for (const c of targets) {
      if (left <= 0) break;
      const r = rem.get(c.id) || 0;
      if (r <= 0) continue;
      const used = Math.min(r, left);
      rem.set(c.id, r - used);
      left -= used;
      const a = getAbono(p);
      const m = mondayOf(c.date);
      a.byMonday.set(m, (a.byMonday.get(m) || 0) + used);
    }
    return left;
  };

  // 1. Pagos de un solo pedido → PAGADO (lo que sobre va como abono normal)
  const pool: { p: PaymentRecord; left: number }[] = [];
  pays.forEach((p) => {
    if (skip.has(p.id)) return;
    const link = p.id.match(LINK_RE);
    const linked = link ? debts.find((c) => c.id === link[1]) : undefined;
    if (!linked) {
      pool.push({ p, left: cents(p.amount) });
      return;
    }
    const r = rem.get(linked.id) || 0;
    if (r <= cents(p.amount)) {
      rem.set(linked.id, 0);
      paidIds.add(linked.id);
      pool.push({ p, left: cents(p.amount) - r });
    } else {
      pool.push({ p, left: apply(p, [linked], cents(p.amount)) });
    }
  });

  // 2. Lo demás, del pedido más antiguo al más nuevo
  let creditCents = 0;
  pool.forEach(({ p, left }) => {
    if (left > 0) creditCents += apply(p, debts, left);
  });

  const weeksMap = new Map<string, StatementWeek>();
  cons.forEach((c) => {
    const monday = mondayOf(c.date);
    let w = weeksMap.get(monday);
    if (!w) {
      w = { monday, saturday: addDays(monday, 5), isCurrent: monday === thisMonday, items: [], deudaCents: 0, abonoCents: 0, openCents: 0 };
      weeksMap.set(monday, w);
    }
    const paid = paidIds.has(c.id);
    w.items.push({ consumption: c, paid });
    if (!paid) {
      w.deudaCents += cents(c.total);
      w.openCents += rem.get(c.id) || 0;
    }
  });
  const weeks = [...weeksMap.values()].sort((a, b) => a.monday.localeCompare(b.monday));
  weeks.forEach((w) => (w.abonoCents = w.deudaCents - w.openCents));
  const saldoCents = weeks.reduce((s, w) => s + w.openCents, 0);
  return { weeks, abonos, creditCents, saldoCents };
}

const SEP = `--------------------------------\n`;
const FOOTER = `_¡Muchas gracias por su preferencia! Fuente de Soda Criss._`;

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
  const { weeks, abonos, creditCents, saldoCents } = computeStatementWeeks(consumptions, payments, today);
  const custom = Array.isArray(selectedMondays);
  const open = weeks.filter((w) => w.openCents > 0);

  let msg = `*FUENTE DE SODA CRISS* 🍽️\n`;
  msg += `*ESTADO DE CUENTA - ${clientName.toUpperCase()}*\n`;
  msg += `📅 *Fecha:* ${ddmm(today)}/${today.slice(0, 4)}\n`;
  msg += SEP;

  if (!custom && saldoCents <= 0) {
    msg += `✅ *No tiene deuda pendiente.*\n`;
    if (creditCents > 0) msg += `💚 *Saldo a favor:* ${money(creditCents)}\n`;
    msg += `\n${FOOTER}`;
    return { message: msg, saldoCents: 0 };
  }

  // Semanas a detallar y su título
  let detailed: { title: string; w: StatementWeek }[];
  if (custom) {
    const sel = new Set(selectedMondays);
    detailed = weeks
      .filter((w) => sel.has(w.monday))
      .map((w) => ({ title: w.isCurrent ? 'SEMANA ACTUAL' : 'SEMANA', w }));
  } else {
    const thisMonday = mondayOf(today);
    const dow = weekday(today);
    const titles = new Map<string, string>([
      [thisMonday, 'ESTA SEMANA'],
      [addDays(thisMonday, -7), 'SEMANA PASADA'],
    ]);
    if (!(dow === 6 || dow === 0)) titles.set(addDays(thisMonday, -14), 'SEMANA ANTEPASADA');
    detailed = open.filter((w) => titles.has(w.monday)).map((w) => ({ title: titles.get(w.monday)!, w }));
  }
  const detailedMondays = new Set(detailed.map((d) => d.w.monday));
  const cuentaPasada = open.filter((w) => !detailedMondays.has(w.monday)).reduce((s, w) => s + w.openCents, 0);

  if (cuentaPasada > 0) {
    msg += `🗂️ *${custom ? 'OTRAS SEMANAS PENDIENTES' : 'CUENTA PASADA'}:* ${money(cuentaPasada)}\n`;
    msg += SEP;
  }

  detailed.forEach(({ title, w }) => {
    const pagada = w.openCents <= 0;
    // Semana pagada a medias (un abono ya cubrió una parte): se muestra lo que le falta
    const aMedias = !pagada && w.abonoCents > 0;
    const estado = pagada ? ' ✅ (Pagado)' : aMedias ? ` ⚠️ (Falta pagar: ${money(w.openCents)})` : '';
    msg += `*${title}* (${ddmm(w.monday)} al ${ddmm(w.saturday)})${estado}\n`;
    w.items.forEach(({ consumption: c, paid }) => {
      msg += `• ${c.dayOfWeek} ${ddmm(c.date)}: ${describeConsumption(c)} -> *${paid ? 'PAGADO' : money(cents(c.total))}*\n`;
    });
    msg += `_Subtotal: ${money(w.deudaCents)}_\n`;
    msg += SEP;
  });

  // Abonos: solo la parte aplicada a semanas detalladas que aún deben
  const owedDetailed = new Set(detailed.filter((d) => d.w.openCents > 0).map((d) => d.w.monday));
  const abonoLines = abonos
    .map(({ payment, byMonday }) => ({
      payment,
      amount: [...byMonday.entries()].filter(([m]) => owedDetailed.has(m)).reduce((s, [, v]) => s + v, 0),
    }))
    .filter((a) => a.amount > 0);
  if (abonoLines.length > 0) {
    msg += `*ABONOS A CUENTA:*\n`;
    abonoLines.forEach(({ payment: p, amount }) => {
      const partial = amount < cents(p.amount) ? ` (de un pago de ${money(cents(p.amount))})` : '';
      msg += `✅ ${p.dayOfWeek} ${ddmm(p.date)}: ${money(amount)} (${p.method.toUpperCase()})${partial}\n`;
    });
    msg += `_Total abonado: ${money(abonoLines.reduce((s, a) => s + a.amount, 0))}_\n`;
    msg += SEP;
  }

  const total = cuentaPasada + detailed.reduce((s, d) => s + d.w.openCents, 0);
  if (total > 0) msg += `⚠️ *SALDO PENDIENTE: ${money(total)}*\n\n`;
  else {
    msg += `✅ *No tiene deuda pendiente.*\n`;
    if (creditCents > 0) msg += `💚 *Saldo a favor:* ${money(creditCents)}\n`;
    msg += `\n`;
  }
  msg += FOOTER;
  return { message: msg, saldoCents: total };
}
