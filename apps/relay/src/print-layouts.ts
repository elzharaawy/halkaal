import {
  courseName,
  DEFAULT_RECEIPT_FOOTER,
  formatMinor,
  METHOD_LABEL,
  orderPlace,
  settledLine,
  typedPhoneLabel,
  unpaidMark,
  type KitchenTicket,
  type Payment,
  secondLine,
  type Receipt,
  type ReceiptLogo,
} from '@tably/domain';
import { EscPos } from './escpos';

/*
 * What goes on paper. Kitchen tickets follow the kitchen display (station, order and table large, lines by course
 * with modifiers, seat and notes); receipts follow the terminal's receipt screen line for line.
 */

const time = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleTimeString('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23',
  });

const dateTime = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleString('en-US', {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  });

/** A kitchen ticket: one per station per send, as the kitchen display shows it. */
export function kitchenTicket(
  t: KitchenTicket,
  opts: {
    stationName: string | null;
    courseNames: string[];
    timezone: string;
    columns: number;
    /** Printed again: whether it came out before (REPRINT) or never did (late), who asked and why. */
    again?: { late: boolean; name: string; at: string; reason: string };
  },
): Buffer {
  const p = new EscPos(opts.columns);
  if (opts.again) {
    const { late, name, at, reason } = opts.again;
    p.align('center').bold(true).large(true);
    p.text(late ? 'PRINTED LATE' : 'REPRINT').large(false);
    p.text(late ? 'was not printed before' : 'do not make twice').bold(false);
    p.text(`${name} ${time(at, opts.timezone)} - ${reason}`).rule();
  }
  p.align('center').bold(true);
  if (opts.stationName) p.text(opts.stationName.toUpperCase());
  p.large(true).text(
    `#${t.orderNumber} ${t.orderType === 'dine_in' && !t.tableName ? 'Dine in' : orderPlace({ type: t.orderType, tableName: t.tableName })}`,
  );
  // Who it is for, by first name: where it goes is on the receipt only.
  if (t.deliveryName) p.text(t.deliveryName);
  p.large(false).bold(false);
  p.text([t.serverName, `Sent ${time(t.sentAt, opts.timezone)}`].filter(Boolean).join(' - '));
  p.align('left').rule();
  let course: number | null = null;
  for (const l of t.lines) {
    if (l.course !== course) {
      course = l.course;
      p.bold(true).text(courseName(opts.courseNames, l.course).toUpperCase()).bold(false);
    }
    p.large(true).text(`${l.quantity} x ${l.name}`).large(false);
    for (const m of l.modifiers) p.text(`   + ${m}`);
    if (l.seat) p.text(`   Seat ${l.seat}`);
    if (l.note) p.bold(true).text(`   ! ${l.note}`).bold(false);
  }
  p.rule().feed(3).cut();
  return p.bytes();
}

const rate = (ppm: number) => `${(ppm / 10_000).toFixed(3).replace(/\.?0+$/, '')}%`;
const method = (p: Payment) =>
  p.method === 'account'
    ? ['Guest credit', p.customerName].filter(Boolean).join(', ')
    : METHOD_LABEL[p.method];

const printLogo = (p: EscPos, l: ReceiptLogo) =>
  p
    .align('center')
    .image({ width: l.width, height: l.height, data: Buffer.from(l.data, 'base64') })
    .feed(1);

/** A customer receipt, or the bill before it is paid: the same lines as the terminal's receipt screen. */
export function receipt(r: Receipt, columns: number, logo?: ReceiptLogo | null): Buffer {
  const p = new EscPos(columns);
  if (logo) printLogo(p, logo);
  p.align('center').bold(true).large(true).text(r.businessName).large(false).bold(false);
  if (r.legalName && r.legalName !== r.businessName) p.text(r.legalName);
  p.text(r.locationName);
  for (const a of r.address) p.text(a);
  if (r.taxNumber) p.text(`Tax ID ${r.taxNumber}`);
  const mark = unpaidMark(r) ?? (r.copy ? 'COPY' : null);
  if (mark) p.feed(1).bold(true).large(true).text(mark).large(false).bold(false);
  p.align('left').rule();
  p.text(`Order #${r.orderNumber} - ${orderPlace({ type: r.orderType, tableName: r.tableName })}`);
  p.text(dateTime(r.closedAt ?? r.openedAt, r.timezone));
  if (r.serverName) p.text(`Served by ${r.serverName}`);
  if (r.delivery) {
    p.rule().bold(true).text(`Deliver to ${r.delivery.name}`).bold(false);
    p.text(typedPhoneLabel(r.delivery.phone));
    for (const line of r.delivery.address.split('\n')) p.text(line);
  }
  p.rule();
  for (const l of r.lines) {
    p.row(`${l.quantity} x ${l.name}`, formatMinor(l.netMinor));
    if (l.modifiers.length) p.text(`  ${l.modifiers.join(', ')}`);
    if (l.complimentary > 0)
      p.text(
        l.complimentary === l.quantity ? '  Complimentary' : `  ${l.complimentary} complimentary`,
      );
  }
  p.rule();
  p.row('Subtotal', formatMinor(r.subtotalMinor));
  for (const d of r.discounts ?? []) p.row(d.label, `-${formatMinor(d.amountMinor)}`);
  for (const t of r.taxes) p.row(`Tax ${rate(t.ratePpm)}`, formatMinor(t.taxMinor));
  p.bold(true).row('Total', formatMinor(r.totalMinor)).bold(false);
  if (r.second) p.align('right').text(secondLine(r.second)).align('left');
  p.rule();
  for (const pay of r.payments) {
    if (pay.kind === 'refund') {
      p.row(
        ['Refund', method(pay), pay.reference ? `approval ${pay.reference}` : null]
          .filter(Boolean)
          .join(' - '),
        `-${formatMinor(pay.amountMinor + pay.tipMinor)}`,
      );
      if (pay.reason) p.text(`  ${pay.reason}`);
      continue;
    }
    p.row(
      [method(pay), pay.label, pay.reference ? `approval ${pay.reference}` : null]
        .filter(Boolean)
        .join(' - '),
      formatMinor(
        pay.method === 'cash'
          ? (pay.tenderedMinor ?? pay.amountMinor)
          : pay.amountMinor + pay.tipMinor,
      ),
    );
    if (pay.tipMinor > 0) p.row('Tip', formatMinor(pay.tipMinor), 2);
    if (pay.method === 'cash' && pay.changeMinor > 0)
      p.row('Change', formatMinor(pay.changeMinor), 2);
  }
  const settled = settledLine(r);
  p.bold(true);
  if (unpaidMark(r)) p.large(true).row('Balance due', formatMinor(r.balanceMinor)).large(false);
  else if (r.balanceMinor > 0) p.row('Balance due', formatMinor(r.balanceMinor));
  else p.row(settled.label, formatMinor(settled.amountMinor));
  p.bold(false);
  if (r.tipsMinor > 0) {
    p.row('Tips', formatMinor(r.tipsMinor));
    p.bold(true)
      .row('Total with tips', formatMinor(r.paidMinor + r.tipsMinor))
      .bold(false);
  }
  if (r.refundedMinor > 0)
    p.bold(true)
      .row('Refunded', `-${formatMinor(r.refundedMinor + r.refundedTipsMinor)}`)
      .bold(false);
  // The slip the guest signs; the venue keeps it.
  const account = r.payments.find((x) => x.method === 'account' && x.kind === 'payment');
  if (account)
    p.rule()
      .feed(2)
      .text(`Signed: ${'_'.repeat(Math.max(8, columns - 8))}`)
      .text(account.customerName ?? '');
  p.rule().align('center');
  for (const line of (r.footer ?? DEFAULT_RECEIPT_FOOTER).split(/\r?\n/)) p.text(line);
  p.feed(3).cut();
  return p.bytes();
}

/** The console's Test print: what the printer is set up for, so staff can see the right paper came out. */
export function testPage(opts: {
  printerName: string;
  address: string;
  columns: number;
  prints: string[];
  relayName: string;
  locationName: string | null;
  at: Date;
  timezone: string;
  logo?: ReceiptLogo | null;
}): Buffer {
  const p = new EscPos(opts.columns);
  if (opts.logo) printLogo(p, opts.logo);
  p.align('center').bold(true).large(true).text('Test print').large(false).bold(false);
  p.text(opts.printerName);
  p.align('left').rule();
  p.row('Address', opts.address);
  p.row('Paper', opts.columns >= 48 ? '80 mm' : '58 mm');
  p.text(`Prints: ${opts.prints.length ? opts.prints.join(', ') : 'nothing yet'}`);
  p.row('Relay', opts.relayName);
  if (opts.locationName) p.row('Location', opts.locationName);
  p.row('Time', dateTime(opts.at.toISOString(), opts.timezone));
  p.rule();
  // A ruler: every column numbered, so a wrong paper width shows at once.
  p.text(Array.from({ length: opts.columns }, (_, i) => String((i + 1) % 10)).join(''));
  p.rule().feed(3).cut();
  return p.bytes();
}
