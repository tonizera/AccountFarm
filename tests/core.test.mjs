import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { generateTotp, extractTotpSecretFromText, isValidBase32Secret } from '../src/totp.mjs';
import { generatePersona, generateStrongPassword } from '../src/persona.mjs';
import { createStorage, formatAccountCard } from '../src/storage.mjs';
import { extractVerificationCode } from '../src/pequi.mjs';
import { parseUiXml, escapeAndroidShellText, findNodesByText, findEditTexts } from '../src/adb.mjs';

test('TOTP segue vetores oficiais da RFC 6238 (SHA-1)', () => {
  // Segredo RFC 6238: ASCII "12345678901234567890" -> Base32 "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
  const rfcSecret = 'GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ';

  const t1 = generateTotp(rfcSecret, { digits: 8, period: 30, timestampMs: 59 * 1000 });
  assert.equal(t1.code, '94287082');

  const t1Six = generateTotp(rfcSecret, { digits: 6, period: 30, timestampMs: 59 * 1000 });
  assert.equal(t1Six.code, '287082');

  const t2 = generateTotp(rfcSecret, { digits: 8, period: 30, timestampMs: 1111111109 * 1000 });
  assert.equal(t2.code, '07081804');
});

test('extractTotpSecretFromText extrai chave Base32 agrupada em blocos de 4 do Facebook', () => {
  const screenText = `
    Configure o app autenticador
    Copie esta chave no seu aplicativo:
    JBSW Y3DP EHPK 3PXP ABCD EFGH 2345 6723
    Depois clique em Avançar.
  `;
  const extracted = extractTotpSecretFromText(screenText);
  assert.equal(extracted, 'JBSWY3DPEHPK3PXPABCDEFGH23456723');
  assert.equal(isValidBase32Secret(extracted), true);
});

test('generatePersona gera dados válidos e seguros para digitação via ADB', () => {
  for (let i = 0; i < 20; i++) {
    const p = generatePersona();
    assert.match(p.outlookEmail, /^[a-z0-9._]+@outlook\.com$/);
    assert.ok(p.age >= 23 && p.age <= 43);
    assert.ok(['M', 'F'].includes(p.gender));
    assert.doesNotMatch(p.firstName, /[^A-Za-z]/);
    assert.doesNotMatch(p.lastName, /[^A-Za-z]/);
    assert.ok(p.outlookPassword.length >= 12);
    assert.doesNotMatch(p.outlookPassword, /\s/);
  }
  const pwd = generateStrongPassword(14);
  assert.equal(pwd.length, 14);
  assert.match(pwd, /[A-Z]/);
  assert.match(pwd, /[a-z]/);
  assert.match(pwd, /[0-9]/);
});

test('storage salva JSON + CSV enxuto (somente Outlook + Facebook), calcula +24h e registra IPs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'accountfarm-test-'));
  try {
    const storage = createStorage(tmpDir);
    const createdIso = '2026-12-06T10:00:00.000Z';
    const saved = storage.saveAccount({
      created_at: createdIso,
      status: 'ready_wait_24h',
      outlook_email: 'lucas.silva123@outlook.com',
      outlook_password: 'Abc@12345678',
      fb_email: 'lucas.silva123@outlook.com',
      fb_password: 'Xyz#87654321',
      fb_2fa: 'JBSWY3DPEHPK3PXP',
    });

    assert.equal(saved.ready_at_24h, '2026-12-07T10:00:00.000Z');
    assert.equal(storage.loadAccounts().length, 1);

    const csvLines = fs.readFileSync(storage.csvPath, 'utf8').trim().split(/\r?\n/);
    assert.equal(csvLines[0], 'outlook_email,outlook_password,fb_email,fb_password,fb_2fa');
    assert.equal(
      csvLines[1],
      'lucas.silva123@outlook.com,Abc@12345678,lucas.silva123@outlook.com,Xyz#87654321,JBSWY3DPEHPK3PXP'
    );

    storage.recordUsedIp({ ipv4: '187.90.204.107', ipv6: '2804:18:862:f621:1:0:c787:4692' });
    assert.equal(storage.loadUsedIps().length, 1);

    const card = formatAccountCard(saved);
    assert.ok(card.includes('OUTLOOK'));
    assert.ok(card.includes('FACEBOOK'));
    assert.ok(card.includes('lucas.silva123@outlook.com'));
    assert.ok(card.includes('JBSWY3DPEHPK3PXP'));
    assert.ok(!card.includes('Recuperação'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extractVerificationCode extrai código do campo m.code ou do corpo do e-mail', () => {
  assert.equal(extractVerificationCode({ code: '482910', body: '' }), '482910');
  assert.equal(
    extractVerificationCode({
      subject: 'Código de segurança da conta Microsoft',
      body: 'Use o seguinte código de segurança para sua conta: 739104',
    }),
    '739104'
  );
});

test('parseUiXml e helpers localizam campos e botões corretamente', () => {
  const sampleXml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
    <hierarchy rotation="0">
      <node index="0" text="Criar conta" resource-id="title" class="android.widget.TextView" package="mark.via.gp" clickable="false" enabled="true" focused="false" password="false" checked="false" bounds="[40,200][500,280]" />
      <node index="1" text="" content-desc="Novo email" resource-id="email_input" class="android.widget.EditText" package="mark.via.gp" clickable="true" enabled="true" focused="false" password="false" checked="false" bounds="[40,320][1040,440]" />
      <node index="2" text="Avançar" resource-id="next_btn" class="android.widget.Button" package="mark.via.gp" clickable="true" enabled="true" focused="false" password="false" checked="false" bounds="[700,500][1040,600]" />
    </hierarchy>`;

  const nodes = parseUiXml(sampleXml);
  assert.equal(nodes.length, 3);

  const inputs = findEditTexts(nodes);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].bounds.cx, 540);
  assert.equal(inputs[0].bounds.cy, 380);

  const nextBtns = findNodesByText(nodes, /^avan[cç]ar$/i);
  assert.equal(nextBtns.length, 1);
  assert.equal(nextBtns[0].bounds.cx, 870);

  assert.equal(escapeAndroidShellText('Abc @123!'), 'Abc%s@123\\!');
});
