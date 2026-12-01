# Briefings

Pedidos fechados que a sessão de planejamento (mesa) entrega para quem executa. Um arquivo por pedido:
`AAAA-MM-DD-nome-curto.md`. Os abertos aparecem sozinhos ao abrir cada sessão.

Modelo:

```markdown
# Nome curto do que vai ser feito
Estado: aberto
De: s-ab12cd (mesa) · Para: executor
Aprovado pelo dono em: 2026-11-30

## O que fazer
Uma frase com o resultado esperado, nas palavras do dono.

## Pode mexer
- caminho/arquivo.ts

## Não mexer
- o que fica de fora

## Decidido (não rediscutir)
- decisão 1

## Como conferir
- comando de teste / tela a abrir / o que tem que aparecer

## Resultado (quem executou preenche)
- 
```

Estados: `aberto` → `em construção (s-xxxxxx)` → `feito` (ou `cancelado`). Feito e cancelado somem da lista.
