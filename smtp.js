import tls from 'node:tls';
import { createInterface } from 'node:readline';

export async function sendSmtpEmail({ host = 'smtp.gmail.com', port = 465, user, pass, from, to, subject, html, text }) {
  if (!user || !pass || !from) throw new Error('SMTP settings are incomplete');
  const socket = tls.connect({ host, port: Number(port), servername: host });
  socket.setTimeout(12000, () => socket.destroy(new Error('SMTP connection timed out')));
  const reader = createInterface({ input: socket, crlfDelay: Infinity });
  const iterator = reader[Symbol.asyncIterator]();
  const response = async () => {
    let item = await iterator.next();
    if (item.done) throw new Error('SMTP connection closed');
    let line = item.value, code = Number(line.slice(0, 3));
    while (line[3] === '-') {
      item = await iterator.next();
      if (item.done) throw new Error('SMTP connection closed');
      line = item.value;
    }
    if (code < 200 || code >= 400) throw new Error('SMTP server rejected command: ' + line);
  };
  const command = async value => { socket.write(value + '\r\n'); await response(); };
  try {
    await new Promise((resolve, reject) => { socket.once('secureConnect', resolve); socket.once('error', reject); });
    await response();
    await command('EHLO resqo.app');
    await command('AUTH LOGIN');
    await command(Buffer.from(user).toString('base64'));
    await command(Buffer.from(pass.replace(/\s/g, '')).toString('base64'));
    const sender = String(from).match(/<([^>]+)>/)?.[1] || user;
    await command('MAIL FROM:<' + sender + '>');
    await command('RCPT TO:<' + to + '>');
    await command('DATA');
    const boundary = 'resqo_' + Date.now().toString(16);
    const headers = ['From: ' + String(from).replace(/[\r\n]/g, ''), 'To: ' + to, 'Subject: ' + String(subject).replace(/[\r\n]/g, ''), 'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="' + boundary + '"'];
    const body = [...headers, '', '--' + boundary, 'Content-Type: text/plain; charset=UTF-8', '', text, '--' + boundary, 'Content-Type: text/html; charset=UTF-8', '', html, '--' + boundary + '--', ''].join('\r\n').replace(/(^|\r\n)\./g, '$1..');
    socket.write(body + '\r\n.\r\n');
    await response();
    await command('QUIT');
  } finally {
    reader.close();
    socket.end();
  }
}
