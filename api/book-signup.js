import { promises as dns } from 'node:dns';

// Domínios de e-mail descartável/temporário e erros de digitação comuns.
const BLOCKED_DOMAINS = new Set([
  'mailinator.com','guerrillamail.com','10minutemail.com','tempmail.com','temp-mail.org','yopmail.com',
  'trashmail.com','sharklasers.com','getnada.com','dispostable.com','maildrop.cc','throwawaymail.com',
  'fakeinbox.com','mintemail.com','emailondeck.com','moakt.com','tempail.com','mohmal.com',
  'example.com','example.org','example.net','test.com','teste.com','email.com','abc.com','asd.com',
  'gmial.com','gmai.com','gamil.com','gnail.com','hotmial.com','hotmal.com','outlok.com','yaho.com'
]);

// Confere formato, domínio bloqueado e se o domínio recebe e-mail (registro MX).
async function emailLooksReal(email) {
  const m = /^[^\s@]+@([^\s@]+\.[a-z]{2,})$/i.exec(String(email || '').trim());
  if (!m) return false;
  const domain = m[1].toLowerCase();
  if (BLOCKED_DOMAINS.has(domain)) return false;
  try {
    const mx = await Promise.race([
      dns.resolveMx(domain),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))
    ]);
    return Array.isArray(mx) && mx.some(r => r.exchange && r.exchange !== '.');
  } catch (e) {
    // Domínio inexistente ou sem MX: recusa. Falha/timeout de DNS: não bloqueia a pessoa.
    return !(e.code === 'ENOTFOUND' || e.code === 'ENODATA');
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { nome, email, telefone, idioma, tipo } = req.body;

  if (!nome || !email || !idioma) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  if ((tipo === 'trilha_ai_engineer' || tipo === 'kit_casos' || tipo === 'repos_github') && !(await emailLooksReal(email))) {
    return res.status(400).json({ error: 'invalid_email' });
  }

  try {
    // Determinar qual chave e lista usar baseado no idioma e tipo
    const brevoConfig = {
      'pt-br': {
        apiKey: process.env.BREVO_API_KEY_PT,
        book: { listId: 8, formspreeId: 'xdeokbql' },
        mentoria_individual: { listId: 10 },
        mentoria_corporativa: { listId: 11 },
        // Isca "Trilha AI Engineer 2027" (/br/material): lista #15 do Brevo
        // (pode ser trocada pela variável BREVO_LIST_TRILHA_AI_PT na Vercel).
        trilha_ai_engineer: { listId: Number(process.env.BREVO_LIST_TRILHA_AI_PT) || 15 },
        // Isca "Kit Estudos de Caso" (/br/casos): lista #16 "Kit Estudos de Caso" do Brevo, que dispara a
        // automação "Kit Casos - Entrega" com o PDF do kit (pode ser trocada por BREVO_LIST_CASOS_PT na Vercel).
        kit_casos: { listId: Number(process.env.BREVO_LIST_CASOS_PT) || 16 },
        // Isca "10 repositórios no GitHub" (/br/github). Sem BREVO_LIST_REPOS_PT o contato
        // entra no Brevo sem lista (não dispara a automação das outras iscas).
        repos_github: { listId: Number(process.env.BREVO_LIST_REPOS_PT) || null }
      },
      'en-au': {
        apiKey: process.env.BREVO_API_KEY_EN,
        book: { listId: 9, formspreeId: 'mqpkanrg' },
        mentoria_individual: { listId: 12 },
        mentoria_corporativa: { listId: 13 }
      }
    };

    const langConfig = brevoConfig[idioma];
    if (!langConfig) {
      return res.status(400).json({ error: 'Invalid language' });
    }

    // Escolher a configuração correta baseado no tipo
    let config = langConfig[tipo] || langConfig.book;
    if (!config) {
      return res.status(400).json({ error: 'Invalid type' });
    }

    config.apiKey = langConfig.apiKey;

    // Enviar para Brevo
    const brevoResponse = await fetch('https://api.brevo.com/v3/contacts', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'api-key': config.apiKey
      },
      body: JSON.stringify({
        email: email,
        firstName: nome,
        phone: telefone || null,
        attributes: { NOME: nome, FIRSTNAME: nome }, // a conta do Brevo usa NOME (PT); os e-mails leem contact.NOME
        listIds: config.listId ? [config.listId] : [],
        updateEnabled: true
      })
    });

    if (!brevoResponse.ok) {
      const brevoText = await brevoResponse.text();
      console.error('Brevo error:', brevoText);
      if (tipo === 'trilha_ai_engineer' || tipo === 'repos_github') {
        // Para a isca, o contato é o objetivo: avisa a página em vez de fingir sucesso.
        let code = '', message = '';
        try { const j = JSON.parse(brevoText); code = j.code || ''; message = String(j.message || '').slice(0, 160); } catch (e) {}
        const keyInfo = config.apiKey ? `len ${config.apiKey.length}, ${config.apiKey.slice(0, 8)}...` : 'ausente';
        return res.status(502).json({ error: 'brevo', status: brevoResponse.status, code, message, key: keyInfo });
      }
      // Continuar mesmo se Brevo falhar, para não bloquear o usuário
    }

    // Enviar para Formspree como backup (apenas para formulário de livro)
    if (config.formspreeId) {
      const formData = new FormData();
      formData.append('nome', nome);
      formData.append('email', email);

      const formspreeResponse = await fetch(`https://formspree.io/f/${config.formspreeId}`, {
        method: 'POST',
        body: formData,
        headers: {
          'Accept': 'application/json'
        }
      });

      if (!formspreeResponse.ok) {
        return res.status(500).json({ error: 'Failed to submit form' });
      }
    }

    return res.status(200).json({ success: true, message: 'Form submitted successfully' });
  } catch (error) {
    console.error('Error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
