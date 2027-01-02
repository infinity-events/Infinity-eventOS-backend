import { Logger } from '@nestjs/common';
import { Resend } from 'resend';

const logger = new Logger('RentalMail');
const copy = 'riccardo.orsi08@icloud.com';
const escapeHtml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export async function sendRentalSummary(rental: {
  id: string;
  customerName: string;
  expectedReturnAt: Date | null;
  notes?: string | null;
  items: { asset: { name: string; assetCode: string } }[];
}, email: string) {
  try {
    const key = process.env.RESEND_API_KEY;
    const from =
      process.env.RESEND_RENTAL_FROM_EMAIL?.trim() ||
      'Infinity EventOS | Noleggi <noleggi@infinityeventos.dpdns.org>';
    if (!key) throw new Error('Configurazione Resend incompleta');
    const name = rental.customerName.replace(/[\r\n]+/g, ' ').trim();
    const due = rental.expectedReturnAt
      ? rental.expectedReturnAt.toLocaleString('it-IT', {
          timeZone: 'Europe/Rome', dateStyle: 'long', timeStyle: 'short',
        }) + ' (ora italiana)'
      : 'Da concordare';
    const notes = rental.notes?.trim();
    const rows = rental.items.map(({ asset }) => [asset.name, asset.assetCode]);
    const subject = 'Riepilogo noleggio materiale - ' + name;
    const { error } = await new Resend(key).emails.send({
      from, to: email, cc: email.toLowerCase() === copy ? undefined : [copy],
      subject,
      text: [subject, 'Riconsegna prevista: ' + due, ...rows.map(row => row.join(' — ')), ...(notes ? ['Note: ' + notes] : []), 'Infinity EventOS'].join('\n'),
      html: `<div style="background:#f1f5f9;padding:24px 10px;font:15px/1.6 Inter,system-ui,Arial,sans-serif;color:#172033">
        <div style="max-width:580px;margin:auto;background:white;border-radius:16px;overflow:hidden">
          <div style="background:#10182b;color:white;padding:22px 26px;font-weight:700">Infinity EventOS</div>
          <div style="padding:24px">
            <h1 style="font-size:23px;margin:0">Riepilogo noleggio materiale</h1>
            <p>Ciao ${escapeHtml(name)}, ecco il materiale che hai preso a noleggio.</p>
            <div style="padding:16px;background:#eef2ff;color:#3730a3;border-radius:10px">Riconsegna prevista<br><strong>${due}</strong></div>
            <table width="100%" cellspacing="0" cellpadding="9" style="text-align:left;font-size:14px;margin-top:18px">
              <tr><th>Materiale</th><th>Codice</th></tr>
              ${rows.map(row => '<tr>' + row.map(value => '<td style="border-top:1px solid #e2e8f0">' + escapeHtml(value) + '</td>').join('') + '</tr>').join('')}
            </table>
            ${notes ? '<p><strong>Note</strong><br>' + escapeHtml(notes).replace(/\r?\n/g, '<br>') + '</p>' : ''}
            <p style="color:#526079;font-size:13px">Totale articoli: ${rows.length}</p>
          </div>
        </div></div>`,
    }, { idempotencyKey: 'rental-' + rental.id });
    if (error) throw new Error(error.name);
    return true;
  } catch (error) {
    logger.error(`Noleggio ${rental.id}: email non inviata (${error instanceof Error ? error.message : 'errore Resend'})`);
    return false;
  }
}
