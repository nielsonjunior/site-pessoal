# Hipocampo leve

Memória de trabalho do Claude Code neste repositório. Adaptado de
[JhouCode/hipocampo](https://github.com/JhouCode/hipocampo) (MIT), só com as peças que servem aqui.
Roda com Node e git, no PC (Windows) e na aba Code (nuvem). Não bloqueia ferramenta nem commit.

| arquivo | o que é | quem escreve |
|---|---|---|
| `MAPA.md` | onde fica cada coisa, em poucas linhas | o dono decide; o Claude propõe |
| `BASTAO.md` | o estado AGORA do trabalho (não é histórico) | toda sessão, a cada evento de trabalho |
| `PENDENCIAS.md` | o que ficou para depois, preso aos arquivos | qualquer sessão; o dono confere |
| `briefings/` | pedidos fechados da sessão que planeja para a que executa | a sessão de planejamento (mesa) |
| `hipo.mjs` | os hooks (ligados em `.claude/settings.json`) | só com teste: `node .claude/hipocampo/hipo.mjs teste` |

## Os hooks

- **Ao abrir a sessão e depois de compactar** (`SessionStart`): entrega o mapa, o bastão, os briefings abertos
  e as pendências. Na compactação o resumo automático perde detalhes; o bastão chega inteiro.
- **A cada mensagem** (`UserPromptSubmit`): "vizinhos". Avisa se outra sessão mudou arquivos ou escreveu no
  bastão desde a última mensagem. Ao abrir, também mostra commits no GitHub que esta cópia ainda não tem.
- **Ao editar um arquivo** (`PostToolUse`): se ele tem pendência anotada, avisa.
- **No fim do turno** (`Stop`): cobra **uma vez** a pendência tocada e não resolvida, e o bastão parado
  há mais de 30 min com 2 ou mais arquivos mexidos. Na segunda parada libera (não entra em laço).

## Como as sessões conversam

Uma sessão não fala direto com a outra: elas conversam por arquivos.
1. A **mesa** (sessão de planejamento, Opus, skill `mesa`) conversa com o dono e escreve um briefing em
   `briefings/AAAA-MM-DD-nome.md` com `Estado: aberto`.
2. A sessão que **executa** (ou o subagente `executor`, Sonnet) lê o briefing, muda o estado para
   `em construção`, faz, e anota o resultado no bastão. No fim, `Estado: feito`.
3. Cada linha do bastão termina com o apelido de quem escreveu (`s-ab12cd`, mostrado ao abrir a sessão).
4. No PC as sessões dividem a pasta: o aviso de vizinhos é imediato. Na nuvem cada sessão tem a sua
   cópia: o aviso vem pelo GitHub (é preciso dar `git push` no bastão para a outra sessão ver).

## Modelos (escolhidos pelo custo da tarefa)

| quem | modelo | faz |
|---|---|---|
| sessão principal / mesa | Opus | planeja, decide com o dono, escreve briefing, integra e revisa |
| `executor` | Sonnet | programa um briefing já decidido (mais barato) |
| revisores | Opus | conferem; revisão barata é a que sai mais cara |
| `consultor` | Fable | só para UMA pergunta difícil, quando o dono pedir (é o mais caro) |

## Formatos

Pendência (uma linha; `arquivos:` é opcional e aceita `*` e `**`):

    - [ ] trocar o texto do botão de recarga · arquivos: src/components/Recarga.tsx, src/lib/charge-*

Linha do bastão (mais nova em cima, uma linha por frente de trabalho):

    - 🔄 (2026-11-30 20:40) tela de recarga em construção, falta o teste · s-ab12cd
