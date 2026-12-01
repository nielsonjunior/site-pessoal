#!/usr/bin/env node
// Hipocampo leve: memória de trabalho do Claude Code neste repositório.
//
// Adaptado de github.com/JhouCode/hipocampo (MIT). Só Node (sem pacote) e git.
// Funciona no Linux (aba Code, nuvem) e no Windows (Claude Code no PC).
//
// Ligado em .claude/settings.json. Cada comando é um hook:
//   inicio  SessionStart       entrega o mapa, o bastão, os briefings abertos e as pendências
//                              (também depois de compactar, para o estado do trabalho não se perder)
//   turno   UserPromptSubmit   "vizinhos": o que outra sessão mudou desde a última mensagem
//   mexeu   PostToolUse        avisa quando o arquivo mexido tem pendência anotada
//   fim     Stop               cobra UMA vez: pendência tocada e não resolvida, bastão parado
//
// Regras deste script:
//   - nunca bloqueia ferramenta nem commit; o máximo é pedir ao Claude que continue uma vez;
//   - qualquer erro é engolido (sai 0): hook quebrado não pode travar o trabalho;
//   - cada saída fica abaixo de 9.000 caracteres (o Claude Code corta acima de 10.000).
//
// Teste: node .claude/hipocampo/hipo.mjs teste
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LIMITE_SAIDA = 9000;
const LIMITE_MAPA = 2600;
const LIMITE_BASTAO = 3600;
const LIMITE_PENDENCIAS = 1400;
const LIMITE_BRIEFINGS = 900;
const BASTAO_PARADO_MIN = 30; // bastão sem atualizar há mais que isso, com 2+ arquivos mexidos = lembrete
const AQUI = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- caminhos e estado

function raiz() {
  const d = process.env.CLAUDE_PROJECT_DIR;
  if (d && fs.existsSync(d)) return path.resolve(d);
  return path.resolve(AQUI, '..', '..');
}
const pastaHipo = (r) => path.join(r, '.claude', 'hipocampo');

// Caminho relativo à raiz, sempre com '/'. Vazio se for fora do repo.
function relativo(r, caminho) {
  if (!caminho) return '';
  const abs = path.isAbsolute(caminho) ? caminho : path.join(r, caminho);
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  let rel = path.relative(norm(path.resolve(r)), norm(path.resolve(abs)));
  rel = rel.split(path.sep).join('/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) return '';
  return rel;
}

function arquivoEstado(r, sessao) {
  const base = process.env.HIPO_ESTADO ||
    path.join(os.tmpdir(), 'hipocampo-' + crypto.createHash('sha1').update(r).digest('hex').slice(0, 10));
  fs.mkdirSync(base, { recursive: true });
  const nome = (String(sessao || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)) || 'sem-sessao';
  return path.join(base, nome + '.json');
}
function lerEstado(r, sessao) {
  try { return JSON.parse(fs.readFileSync(arquivoEstado(r, sessao), 'utf8')); } catch { return {}; }
}
function gravarEstado(r, sessao, est) {
  try { fs.writeFileSync(arquivoEstado(r, sessao), JSON.stringify(est)); } catch { /* sem estado, segue */ }
}
function apelido(sessao) {
  const s = String(sessao || '').replace(/[^A-Za-z0-9]/g, '');
  return 's-' + (s.slice(0, 6).toLowerCase() || 'local');
}

function ler(caminho, limite) {
  let t;
  try { t = fs.readFileSync(caminho, 'utf8'); } catch { return ''; }
  if (limite && t.length > limite) {
    t = t.slice(0, limite);
    t = t.slice(0, Math.max(t.lastIndexOf('\n'), 0)) + '\n[… cortado: abra o arquivo inteiro]';
  }
  return t;
}
function cortar(txt, limite, aviso) {
  if (txt.length <= limite) return txt;
  const t = txt.slice(0, limite);
  return t.slice(0, Math.max(t.lastIndexOf('\n'), 0)) + '\n' + aviso;
}

function git(r, args, timeout = 4000) {
  try {
    return execFileSync('git', ['-C', r, ...args], {
      encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    });
  } catch { return ''; }
}

// ---------------------------------------------------------------- pendências

const PEND = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/;

// Pendências abertas de PENDENCIAS.md: [{ texto, padroes }]
function pendencias(r) {
  const saida = [];
  for (const linha of ler(path.join(pastaHipo(r), 'PENDENCIAS.md')).split(/\r?\n/)) {
    const m = PEND.exec(linha);
    if (!m || m[1] !== ' ') continue;
    let texto = m[2].trim();
    let padroes = [];
    const mm = /[·|]\s*arquivos?:\s*(.+)$/i.exec(texto);
    if (mm) {
      padroes = mm[1].split(',').map((p) => p.trim().replace(/^`|`$/g, '')).filter(Boolean);
      texto = texto.slice(0, mm.index).trim();
    }
    saida.push({ texto, padroes });
  }
  return saida;
}

function globParaRegex(g) {
  let s = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { s += '.*'; i++; if (g[i + 1] === '/') i++; } else s += '[^/]*';
    } else if (c === '?') s += '[^/]';
    else s += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + s + '$');
}
function casa(rel, padrao) {
  const p = padrao.replace(/\\/g, '/').replace(/^\.\//, '');
  if (p.endsWith('/')) return rel.startsWith(p);
  if (globParaRegex(p).test(rel)) return true;
  const pasta = p.replace(/\*+$/, '').replace(/\/$/, '');
  return pasta !== '' && rel.startsWith(pasta + '/');
}

// ---------------------------------------------------------------- briefings

function briefingsAbertos(r) {
  const pasta = path.join(pastaHipo(r), 'briefings');
  let nomes;
  try { nomes = fs.readdirSync(pasta).sort(); } catch { return []; }
  const abertos = [];
  for (const nome of nomes) {
    if (!nome.endsWith('.md') || nome.toUpperCase().startsWith('LEIA')) continue;
    const cab = ler(path.join(pasta, nome), 1200);
    const m = /^\s*Estado:\s*(.+)$/im.exec(cab);
    const estado = (m ? m[1].trim() : 'aberto').toLowerCase();
    if (estado.startsWith('feito') || estado.startsWith('cancelado')) continue;
    const t = /^#\s+(.+)$/m.exec(cab);
    abertos.push(`- \`briefings/${nome}\` (${estado})${t ? ': ' + t[1].trim() : ''}`);
  }
  return abertos;
}

// ---------------------------------------------------------------- vizinhos

// Arquivos modificados no disco (git status), sem os da memória de trabalho.
function sujos(r) {
  const arqs = new Set();
  for (const linha of git(r, ['status', '--porcelain', '--untracked-files=all']).split(/\r?\n/)) {
    let c = linha.slice(3).trim().replace(/^"|"$/g, '');
    if (c.includes(' -> ')) c = c.split(' -> ')[1];
    if (c && !c.startsWith('.claude/hipocampo/')) arqs.add(c);
  }
  return arqs;
}

// Data de modificação do bastão, das pendências e dos briefings: muda quando alguém escreve neles.
function assinaturaMemoria(r) {
  const h = pastaHipo(r);
  const sig = {};
  for (const nome of ['BASTAO.md', 'PENDENCIAS.md']) {
    try { sig[nome] = fs.statSync(path.join(h, nome)).mtimeMs; } catch { /* não existe */ }
  }
  try {
    for (const nome of fs.readdirSync(path.join(h, 'briefings'))) {
      sig['briefings/' + nome] = fs.statSync(path.join(h, 'briefings', nome)).mtimeMs;
    }
  } catch { /* sem pasta */ }
  return sig;
}

// Commits no GitHub que esta cópia ainda não tem (outra sessão da aba Code mandou).
function novidadesRemotas(r) {
  if (!git(r, ['remote']).trim()) return [];
  const ramo = git(r, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  git(r, ['fetch', '--quiet', 'origin'], 8000);
  const alvos = [];
  if (ramo && ramo !== 'HEAD') alvos.push(ramo);
  const padrao = git(r, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).trim().replace(/^origin\//, '') || 'main';
  if (!alvos.includes(padrao)) alvos.push(padrao);
  const linhas = [];
  for (const b of alvos) {
    const log = git(r, ['log', '--oneline', '-5', `HEAD..origin/${b}`]).trim();
    if (!log) continue;
    const mem = git(r, ['diff', '--name-only', `HEAD...origin/${b}`, '--', '.claude/hipocampo']).trim();
    linhas.push(`- \`origin/${b}\` tem commits que esta cópia não tem${mem ? ' (mexem no bastão/briefings)' : ''}:`);
    for (const l of log.split(/\r?\n/)) linhas.push('  ' + l);
  }
  return linhas;
}

// ---------------------------------------------------------------- hooks

function inicio(r, dados) {
  const sessao = dados.session_id || '';
  const origem = dados.source || 'startup';
  const h = pastaHipo(r);
  const partes = [];
  partes.push(origem === 'compact'
    ? '# Hipocampo: retomando depois da compactação\nO resumo automático perde detalhes. O BASTÃO abaixo é o estado real do trabalho: confie nele.'
    : '# Hipocampo: memória de trabalho deste repositório');
  partes.push(`Esta sessão: **${apelido(sessao)}**. Assine com esse apelido as linhas que escrever no bastão e nos briefings.`);

  const mapa = ler(path.join(h, 'MAPA.md'), LIMITE_MAPA).trim();
  if (mapa) partes.push(mapa);
  const bastao = ler(path.join(h, 'BASTAO.md'), LIMITE_BASTAO).trim();
  if (bastao) partes.push('## Bastão (`.claude/hipocampo/BASTAO.md`)\n' + bastao);

  const abertos = briefingsAbertos(r);
  if (abertos.length) {
    partes.push('## Briefings abertos (`.claude/hipocampo/briefings/`)\n' +
      cortar(abertos.join('\n'), LIMITE_BRIEFINGS, '- […mais em `.claude/hipocampo/briefings/`]'));
  }
  const pend = pendencias(r);
  if (pend.length) {
    const txt = pend.map((p) => '- ' + p.texto + (p.padroes.length ? ' · arquivos: ' + p.padroes.join(', ') : '')).join('\n');
    partes.push(`## Pendências abertas (${pend.length})\n` + cortar(txt, LIMITE_PENDENCIAS, '- […mais em PENDENCIAS.md]'));
  }
  if (origem === 'startup' || origem === 'resume') {
    const remoto = novidadesRemotas(r);
    if (remoto.length) {
      partes.push('## Vizinhos no GitHub\n' + remoto.slice(0, 14).join('\n') +
        '\nAntes de mexer nesses arquivos, traga as mudanças (`git pull`).');
    }
  }

  const est = lerEstado(r, sessao);
  est.inicio_em ??= Date.now();
  est.sujos_vistos = [...sujos(r)].sort();
  est.memoria = assinaturaMemoria(r);
  est.meus ??= [];
  gravarEstado(r, sessao, est);

  let texto = partes.join('\n\n');
  if (texto.length > LIMITE_SAIDA) texto = texto.slice(0, LIMITE_SAIDA - 60) + '\n[… cortado para caber no limite do hook]';
  return texto;
}

// Vizinhos: o que mudou no disco sem ter sido esta sessão.
function turno(r, dados) {
  const sessao = dados.session_id || '';
  const est = lerEstado(r, sessao);
  if (!est.sujos_vistos) { // sessão sem início registrado: só fotografa
    est.sujos_vistos = [...sujos(r)].sort();
    est.memoria = assinaturaMemoria(r);
    gravarEstado(r, sessao, est);
    return '';
  }
  const meus = new Set(est.meus || []);
  const vistos = new Set(est.sujos_vistos);
  const agora = sujos(r);
  const novos = [...agora].filter((a) => !vistos.has(a) && !meus.has(a)).sort();
  const memAntes = est.memoria || {};
  const memAgora = assinaturaMemoria(r);
  const meusMem = new Set(est.meus_mem || []);
  const mudouMem = Object.keys(memAgora).filter((k) => memAntes[k] !== memAgora[k] && !meusMem.has(k)).sort();
  est.sujos_vistos = [...agora].sort();
  est.memoria = memAgora;
  est.meus_mem = [];
  gravarEstado(r, sessao, est);
  const linhas = [];
  if (novos.length) {
    linhas.push('Arquivos mudados por OUTRA sessão (ou pelo dono) desde a sua última mensagem: ' +
      novos.slice(0, 12).map((a) => '`' + a + '`').join(', ') +
      (novos.length > 12 ? ` e mais ${novos.length - 12}` : '') +
      '. Não inclua esses arquivos no seu commit sem conferir; leia antes de editar.');
  }
  if (mudouMem.length) {
    linhas.push('Outra sessão escreveu na memória de trabalho: ' +
      mudouMem.slice(0, 8).map((k) => '`.claude/hipocampo/' + k + '`').join(', ') + '. Leia antes de seguir.');
  }
  return linhas.length ? '<!-- hipocampo: vizinhos -->\n' + linhas.join('\n') : '';
}

function mexeu(r, dados) {
  const sessao = dados.session_id || '';
  const entrada = dados.tool_input || {};
  const rel = relativo(r, entrada.file_path || entrada.notebook_path || '');
  if (!rel) return '';
  const est = lerEstado(r, sessao);
  if (rel.startsWith('.claude/hipocampo/')) {
    const nome = rel.slice('.claude/hipocampo/'.length);
    est.meus_mem = [...new Set([...(est.meus_mem || []), nome])].sort();
    if (nome === 'BASTAO.md') { est.bastao_em = Date.now(); est.mexidos_turno = []; }
    gravarEstado(r, sessao, est);
    return '';
  }
  est.meus = [...new Set([...(est.meus || []), rel])].sort();
  est.mexidos_turno = [...new Set([...(est.mexidos_turno || []), rel])].sort();
  const achadas = pendencias(r).filter((p) => p.padroes.some((pad) => casa(rel, pad))).map((p) => p.texto);
  if (achadas.length) {
    est.pend_tocadas = est.pend_tocadas || {};
    for (const t of achadas) est.pend_tocadas[t] = rel;
  }
  gravarEstado(r, sessao, est);
  if (!achadas.length) return '';
  const msg = `Pendência anotada neste arquivo (\`${rel}\`): ${achadas.join(' | ')}. ` +
    'Resolva junto se couber no pedido e marque `[x]` em `.claude/hipocampo/PENDENCIAS.md`; se não couber, deixe como está.';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg } });
}

function fim(r, dados) {
  const sessao = dados.session_id || '';
  const est = lerEstado(r, sessao);
  if (dados.stop_hook_active) { // já cobrou neste turno: libera e zera o turno
    est.pend_tocadas = {};
    est.mexidos_turno = [];
    gravarEstado(r, sessao, est);
    return '';
  }
  const abertas = new Set(pendencias(r).map((p) => p.texto));
  const tocadas = Object.entries(est.pend_tocadas || {}).filter(([t]) => abertas.has(t));
  const mexidos = est.mexidos_turno || [];
  const motivos = [];
  if (tocadas.length) {
    motivos.push('Você mexeu em arquivo com pendência ainda aberta: ' +
      tocadas.map(([t, a]) => `${t} (\`${a}\`)`).join('; ') +
      '. Se resolveu, marque [x] em PENDENCIAS.md. Se não, diga em uma linha por que fica.');
  }
  const parado = Date.now() - Number(est.bastao_em || est.inicio_em || 0);
  if (mexidos.length >= 2 && parado > BASTAO_PARADO_MIN * 60000) {
    motivos.push(`Você mexeu em ${mexidos.length} arquivos e o bastão não foi atualizado nesta sessão há mais de ` +
      `${BASTAO_PARADO_MIN} min. Atualize \`.claude/hipocampo/BASTAO.md\` (uma linha, assinada ${apelido(sessao)}: ` +
      'o que fez, o que falta).');
  }
  if (motivos.length) {
    est.bastao_em = Date.now(); // não cobra o bastão de novo no turno seguinte
    gravarEstado(r, sessao, est);
    return JSON.stringify({ decision: 'block', reason: motivos.join(' ') });
  }
  est.pend_tocadas = {};
  est.mexidos_turno = [];
  gravarEstado(r, sessao, est);
  return '';
}

const COMANDOS = { inicio, turno, mexeu, fim };

// ---------------------------------------------------------------- teste

function teste() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hipo-teste-'));
  process.env.HIPO_ESTADO = path.join(base, 'estado');
  const r = path.join(base, 'repo');
  const h = path.join(r, '.claude', 'hipocampo');
  fs.mkdirSync(path.join(h, 'briefings'), { recursive: true });
  fs.mkdirSync(path.join(r, 'src'));
  fs.writeFileSync(path.join(h, 'MAPA.md'), '## Mapa\n- src/: código\n');
  fs.writeFileSync(path.join(h, 'BASTAO.md'), '*Atualizado: 2026-11-30 20:00*\n- 🔄 tela X em construção (s-abc123)\n');
  fs.writeFileSync(path.join(h, 'PENDENCIAS.md'),
    '- [ ] trocar o nome do botão · arquivos: src/tela.tsx\n- [x] coisa feita · arquivos: src/a.ts\n' +
    '- [ ] revisar as rotas · arquivos: src/api/**\n');
  fs.writeFileSync(path.join(h, 'briefings', '2026-11-30-tela.md'), '# Tela nova\nEstado: aberto\n');
  fs.writeFileSync(path.join(h, 'briefings', '2026-11-29-velho.md'), '# Velho\nEstado: feito\n');
  git(r, ['init', '-q']);
  const falhas = [];
  const confere = (nome, cond) => { console.log((cond ? 'ok    ' : 'FALHA ') + nome); if (!cond) falhas.push(nome); };
  const s = { session_id: 'abc123def' };
  const arq = (...p) => path.join(r, ...p);

  let out = inicio(r, { ...s, source: 'startup' });
  confere('início entrega mapa, bastão e apelido', out.includes('## Mapa') && out.includes('tela X') && out.includes('s-abc123'));
  confere('início lista só briefing aberto', out.includes('2026-11-30-tela.md') && !out.includes('Velho'));
  confere('início lista só pendência aberta', out.includes('trocar o nome') && !out.includes('coisa feita'));
  out = inicio(r, { ...s, source: 'compact' });
  confere('compactação avisa que é retomada', out.includes('retomando'));
  confere('saída abaixo do limite', out.length < LIMITE_SAIDA);

  out = mexeu(r, { ...s, tool_input: { file_path: arq('src', 'tela.tsx') } });
  confere('mexer em arquivo com pendência avisa', out.includes('trocar o nome') && out.includes('additionalContext'));
  out = mexeu(r, { ...s, tool_input: { file_path: arq('src', 'api', 'x', 'rota.ts') } });
  confere('padrão ** casa subpasta', out.includes('revisar as rotas'));
  out = mexeu(r, { ...s, tool_input: { file_path: arq('src', 'a.ts') } });
  confere('pendência fechada não avisa', out === '');
  out = fim(r, { ...s, stop_hook_active: false });
  confere('fim cobra pendência tocada', out.includes('"block"') && out.includes('trocar o nome'));
  out = fim(r, { ...s, stop_hook_active: true });
  confere('segunda parada libera (sem laço)', out === '');
  out = fim(r, { ...s, stop_hook_active: false });
  confere('turno seguinte limpo', out === '');

  fs.writeFileSync(arq('src', 'vizinho.ts'), 'x');
  out = turno(r, s);
  confere('vizinhos: arquivo de outra sessão aparece', out.includes('src/vizinho.ts'));
  out = turno(r, s);
  confere('vizinhos: não repete', out === '');
  fs.writeFileSync(arq('src', 'meu.ts'), 'x');
  mexeu(r, { ...s, tool_input: { file_path: arq('src', 'meu.ts') } });
  out = turno(r, s);
  confere('vizinhos: arquivo desta sessão não aparece', !out.includes('meu.ts'));
  const t = new Date(Date.now() + 2000);
  fs.appendFileSync(path.join(h, 'BASTAO.md'), '- outra sessão escreveu (s-zzz999)\n');
  fs.utimesSync(path.join(h, 'BASTAO.md'), t, t);
  out = turno(r, s);
  confere('vizinhos: bastão mudado por outra sessão aparece', out.includes('BASTAO.md'));
  confere('caminho fora do repo é ignorado', mexeu(r, { ...s, tool_input: { file_path: 'C:\\fora\\do\\repo.ts' } }) === '' &&
    mexeu(r, { ...s, tool_input: { file_path: path.join(base, 'fora.ts') } }) === '');
  const outro = { session_id: 'zzz999' };
  inicio(r, { ...outro, source: 'startup' });
  out = mexeu(r, { ...outro, tool_input: { file_path: arq('src', 'b1.ts') } });
  mexeu(r, { ...outro, tool_input: { file_path: arq('src', 'b2.ts') } });
  const e = lerEstado(r, 'zzz999'); e.inicio_em = Date.now() - 31 * 60000; gravarEstado(r, 'zzz999', e);
  out = fim(r, { ...outro, stop_hook_active: false });
  confere('bastão parado com 2 arquivos mexidos é cobrado', out.includes('bastão') && out.includes('s-zzz999'));
  out = fim(r, { ...outro, stop_hook_active: false });
  confere('cobrança do bastão não repete no turno seguinte', out === '');

  fs.rmSync(base, { recursive: true, force: true });
  console.log(`\n${falhas.length} falha(s)`);
  return falhas.length ? 1 : 0;
}

// ---------------------------------------------------------------- entrada

const cmd = process.argv[2] || '';
if (cmd === 'teste') {
  process.exit(teste());
} else if (COMANDOS[cmd]) {
  let bruto = '';
  try { if (!process.stdin.isTTY) bruto = fs.readFileSync(0, 'utf8'); } catch { /* sem entrada */ }
  let dados = {};
  try { dados = bruto.trim() ? JSON.parse(bruto) : {}; } catch { dados = {}; }
  try {
    const out = COMANDOS[cmd](raiz(), dados);
    if (out) process.stdout.write(out + '\n');
  } catch { /* nunca trava o trabalho */ }
  process.exit(0);
}
